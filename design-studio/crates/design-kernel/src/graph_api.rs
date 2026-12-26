//! Handle-based editing API over the document.
//!
//! The JS side addresses nodes, tiles and op batches through opaque `u32`
//! handles instead of shuttling JSON per query. Node edits stage transport
//! operations against a persistent store. Undo and redo restore snapshots
//! from the same journal that records whole-document replacements.
mod transform_delta;
mod subtree;
use crate::facet::{self, Facet, FacetKind};
use crate::handles::{Arena, Handle, INVALID};
use crate::ops::{EditScope, EditSource, Op, OpError};
use crate::protocol::{self, Compression, Frame};
use crate::scene::{Document, Node};
use crate::snapshot::NodeStore;
use crate::tile_stack::{Rect, TileKey, TileStack};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

#[derive(Debug)]
pub enum Error {
    Json(String),
    Op(OpError),
    Binary(crate::binfmt::Error),
    UnknownHandle(u32),
    UnknownFacet(String),
    Protocol(String),
    ReadOnly,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Json(e) => write!(f, "json error: {e}"),
            Error::Op(e) => write!(f, "{e}"),
            Error::Binary(e) => write!(f, "{e}"),
            Error::UnknownHandle(raw) => write!(f, "stale or unknown handle {raw}"),
            Error::UnknownFacet(kind) => write!(f, "unknown facet `{kind}`"),
            Error::Protocol(e) => write!(f, "protocol error: {e}"),
            Error::ReadOnly => write!(
                f,
                "document is read-only; write requires writeInReadonly scope"
            ),
        }
    }
}

const HISTORY_LIMIT: usize = 128;

pub const NO_EDIT_SCOPE_ACTIVE: &str = "no edit scope is active";

#[derive(Clone)]
struct GraphSnapshot {
    base: Arc<Document>,
    store: NodeStore,
    /// Cached topology index shared across non-structural edits and restored
    /// in O(1) across undo/redo without rescanning every node in the store.
    derived: Option<Arc<DerivedGraphIndex>>,
    /// Provenance of the edit this history entry reverts (undo stack) or
    /// re-applies (redo stack); the entry travels between both stacks.
    edit_source: EditSource,
}

/// Enveloped op submission: `{"ops":[…],"source":"ai","ignoreUndoRedo":false,
/// "writeInReadonly":false}`. A bare `[…]` array remains the back-compatible
/// default-user submission.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsSubmission {
    ops: Vec<Op>,
    #[serde(default)]
    source: Option<EditSource>,
    #[serde(default)]
    ignore_undo_redo: bool,
    #[serde(default)]
    write_in_readonly: bool,
}

/// Immutable lookup projections derived lazily from the active base/store.
/// Invalidated on every install (commit, undo, redo, import) while node handles
/// themselves stay owned by the arena.
struct DerivedGraphIndex {
    page_by_id: HashMap<String, usize>,
    parents: HashMap<String, String>,
}

pub struct GraphApi {
    base: Arc<Document>,
    store: NodeStore,
    nodes: Arena<String>,
    handle_by_id: HashMap<String, u32>,
    derived: OnceLock<Arc<DerivedGraphIndex>>,
    tiles: TileStack,
    // One chronological journal for document replacements and op batches.
    undo: Vec<GraphSnapshot>,
    redo: Vec<GraphSnapshot>,
    revision: u64,
    scope_strict: bool,
    /// Ambient edit-scope session (openEditScope/closeEditScope analogue).
    /// Commits while a scope is open attach the innermost scope.
    scope_stack: Vec<(EditScope, u32)>,
    next_scope_token: u32,
    /// Scope of the most recent successful commit, including
    /// ignore-undo-redo commits absent from the undo stack.
    last_scope: Option<EditScope>,
    /// Host-owned. Never loaded from document JSON.
    document_readonly: bool,
}

impl GraphApi {
    pub fn new(document_json: &str) -> Result<Self, Error> {
        #[cfg(not(target_arch = "wasm32"))]
        let mut document: Document = crate::scene_store::parse_json_str(document_json)
            .map_err(|e| Error::Json(e.to_string()))?;
        #[cfg(target_arch = "wasm32")]
        let mut document: Document =
            serde_json::from_str(document_json).map_err(|e| Error::Json(e.to_string()))?;
        let store =
            NodeStore::from_owned_json_nodes(std::mem::take(&mut document.nodes), document_json);
        Ok(GraphApi {
            store,
            base: Arc::new(document),
            nodes: Arena::default(),
            handle_by_id: HashMap::new(),
            derived: OnceLock::new(),
            tiles: TileStack::default(),
            undo: Vec::new(),
            redo: Vec::new(),
            revision: 1,
            scope_strict: false,
            scope_stack: Vec::new(),
            next_scope_token: 1,
            last_scope: None,
            document_readonly: false,
        })
    }

    /// The desktop host sets this from the file's OS read-only or lock state.
    /// Document JSON cannot turn it on.
    pub fn set_document_readonly(&mut self, readonly: bool) {
        self.document_readonly = readonly;
    }

    pub fn document_readonly(&self) -> bool {
        self.document_readonly
    }

    fn authorize_write(&self, scope: EditScope) -> Result<EditScope, Error> {
        if self.document_readonly && !scope.write_in_readonly {
            return Err(Error::ReadOnly);
        }
        Ok(scope)
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    fn snapshot(&self, edit_source: EditSource) -> GraphSnapshot {
        GraphSnapshot {
            base: self.base.clone(),
            store: self.store.clone(),
            derived: self.derived.get().cloned(),
            edit_source,
        }
    }

    fn install(&mut self, snapshot: GraphSnapshot) {
        self.base = snapshot.base;
        self.store = snapshot.store;
        self.derived = match snapshot.derived {
            Some(index) => OnceLock::from(index),
            None => OnceLock::new(),
        };
        self.revision += 1;
    }

    fn derived(&self) -> &DerivedGraphIndex {
        self.derived.get_or_init(|| {
            let mut page_by_id = HashMap::with_capacity(self.base.pages.len());
            for (index, page) in self.base.pages.iter().enumerate() {
                page_by_id.entry(page.id.clone()).or_insert(index);
            }
            let mut parents = HashMap::new();
            // Store ids are lexicographically ordered; first occurrence wins,
            // matching the original linear parent scan. Pages are fallback
            // parents in authored order.
            for parent in self.store.ids() {
                if let Some(node) = self.store.get(parent) {
                    for child in &node.children {
                        parents
                            .entry(child.clone())
                            .or_insert_with(|| parent.clone());
                    }
                }
            }
            for page in &self.base.pages {
                for child in &page.children {
                    parents
                        .entry(child.clone())
                        .or_insert_with(|| page.id.clone());
                }
            }
            Arc::new(DerivedGraphIndex {
                page_by_id,
                parents,
            })
        })
    }

    fn retire_missing_handles(&mut self) {
        // Replaying a structural edit must not build the whole parent index
        // just to check handles. Most editor history graphs have no handles.
        // Resolve a page set lazily only on the first missing node.
        let stale: Vec<_> = {
            let mut pages = None;
            self.nodes
                .handles()
                .filter(|h| {
                    self.nodes.get(*h).is_some_and(|id| {
                        if self.store.get(id).is_some() {
                            return false;
                        }
                        if let Some(index) = self.derived.get() {
                            return !index.page_by_id.contains_key(id);
                        }
                        let ids = pages.get_or_insert_with(|| {
                            self.base.pages.iter().map(|page| page.id.as_str())
                                .collect::<std::collections::HashSet<_>>()
                        });
                        !ids.contains(id.as_str())
                    })
                })
                .collect()
        };
        for h in stale {
            if let Some(id) = self.nodes.free(h) {
                if self.handle_by_id.get(&id).copied() == Some(h.raw()) {
                    self.handle_by_id.remove(&id);
                }
            }
        }
    }

    fn commit_scoped(&mut self, next: GraphSnapshot, scope: EditScope) {
        if !scope.ignore_undo_redo {
            self.undo.push(self.snapshot(scope.source));
            if self.undo.len() > HISTORY_LIMIT {
                self.undo.remove(0);
            }
        }
        self.redo.clear();
        self.install(next);
        self.last_scope = Some(scope);
    }

    // -- edit scopes ----------------------------------------------------------

    fn scope_for_commit(&self, explicit: Option<EditScope>) -> Result<EditScope, Error> {
        let scope = if let Some(scope) = explicit {
            scope
        } else if let Some((scope, _)) = self.scope_stack.last() {
            *scope
        } else if self.scope_strict {
            return Err(Error::Protocol(NO_EDIT_SCOPE_ACTIVE.into()));
        } else {
            EditScope::default()
        };
        if self.document_readonly && !scope.write_in_readonly {
            return Err(Error::ReadOnly);
        }
        Ok(scope)
    }

    /// Enable or disable host-owned document read-only mode. When active,
    /// commits fail closed with `Error::ReadOnly` unless the active or explicit
    /// `EditScope` carries `write_in_readonly: true`.
    pub fn set_read_only(&mut self, read_only: bool) {
        self.document_readonly = read_only;
    }

    pub fn is_read_only(&self) -> bool {
        self.document_readonly
    }

    /// When true, every commit must declare a scope (explicit parameter or an
    /// open ambient session); default submissions are rejected with
    /// `NO_EDIT_SCOPE_ACTIVE`. Off by default for old callers.
    pub fn set_edit_scope_strict(&mut self, strict: bool) {
        self.scope_strict = strict;
    }

    pub fn edit_scope_strict(&self) -> bool {
        self.scope_strict
    }

    /// Open an ambient edit scope; every commit until the matching close runs
    /// under it. Returns the token `close_edit_scope` requires.
    pub fn open_edit_scope(&mut self, scope: EditScope) -> u32 {
        let token = self.next_scope_token;
        self.next_scope_token += 1;
        self.scope_stack.push((scope, token));
        token
    }

    pub fn close_edit_scope(&mut self, token: u32) -> Result<(), Error> {
        match self.scope_stack.last() {
            Some((_, top)) if *top == token => {
                self.scope_stack.pop();
                Ok(())
            }
            Some(_) => Err(Error::Protocol(
                "edit scopes must close in LIFO order".into(),
            )),
            None => Err(Error::Protocol("no edit scope is open".into())),
        }
    }

    pub fn active_edit_scope(&self) -> Option<EditScope> {
        self.scope_stack.last().map(|(scope, _)| *scope)
    }

    pub fn edit_scope_depth(&self) -> usize {
        self.scope_stack.len()
    }

    /// Metadata and structurally shared nodes use one bounded history timeline.
    pub fn replace_document(&mut self, document_json: &str) -> Result<u64, Error> {
        self.replace_document_with_scope(document_json, None)
    }

    pub fn replace_document_scoped(
        &mut self,
        document_json: &str,
        scope: EditScope,
    ) -> Result<u64, Error> {
        self.replace_document_with_scope(document_json, Some(scope))
    }

    /// Append a leaf to an augmented editor graph. A page has two projections:
    /// document metadata and an addressable node. Stage both in one undo entry.
    pub fn append_page_leaf_scoped(
        &mut self,
        page_id: &str,
        index: usize,
        node_json: &str,
        scope: EditScope,
    ) -> Result<(), Error> {
        let scope = self.authorize_write(self.scope_for_commit(Some(scope))?)?;
        #[cfg(not(target_arch = "wasm32"))]
        let node: Node = crate::scene_store::parse_json_str(node_json)
            .map_err(|e| Error::Json(e.to_string()))?;
        #[cfg(target_arch = "wasm32")]
        let node: Node = serde_json::from_str(node_json).map_err(|e| Error::Json(e.to_string()))?;
        if node.id.is_empty()
            || node.kind == "page"
            || !node.children.is_empty()
            || self.base.pages.iter().any(|p| p.id == node.id)
        {
            return Err(Error::Protocol("Expected a new page leaf".into()));
        }
        let mut next = self.snapshot(scope.source);
        let page = Arc::make_mut(&mut next.base)
            .pages
            .iter_mut()
            .find(|page| page.id == page_id)
            .ok_or_else(|| Error::Protocol("Missing page for leaf insertion".into()))?;
        if page.children.len() != index
            || !next.store.get(page_id).is_some_and(|projection| {
                projection.id == page_id
                    && projection.kind == "page"
                    && projection.children == page.children
            })
        {
            return Err(Error::Protocol("Stale page projection".into()));
        }
        page.children.push(node.id.clone());
        Op::InsertNode {
            parent: page_id.to_owned(),
            index,
            node: Box::new(node),
        }
        .apply(&mut next.store)
        .map_err(Error::Op)?;
        next.derived = None;
        self.commit_scoped(next, scope);
        Ok(())
    }

    /// Inverse of append_page_leaf_scoped. The page and its addressable
    /// projection must agree before either one can advance. The supplied id
    /// and index are preconditions, never authorization to remove a subtree.
    pub fn remove_page_leaf_scoped(
        &mut self,
        page_id: &str,
        index: usize,
        id: &str,
        scope: EditScope,
    ) -> Result<(), Error> {
        let scope = self.authorize_write(self.scope_for_commit(Some(scope))?)?;
        let stale = || Error::Protocol("Stale page leaf projection".into());
        if id.is_empty()
            || self.base.pages.iter().any(|p| p.id == id)
            || !self.store.get(id).is_some_and(|node| {
                node.id == id && node.kind != "page" && node.children.is_empty()
            })
        {
            return Err(stale());
        }
        let page = self.base.pages.iter().find(|p| p.id == page_id).ok_or_else(stale)?;
        if page.children.len().checked_sub(1) != Some(index)
            || page.children[index] != id
            || page.children[..index].iter().any(|other| other == id)
            || self.base.pages.iter().any(|p| {
                p.id != page_id && p.children.iter().any(|other| other == id)
            })
            || !self.store.get(page_id).is_some_and(|node| {
                node.id == page_id && node.kind == "page" && node.children == page.children
            })
        {
            return Err(stale());
        }
        let mut next = self.snapshot(scope.source);
        let pages = &mut Arc::make_mut(&mut next.base).pages;
        pages.iter_mut().find(|p| p.id == page_id).ok_or_else(stale)?.children.pop();
        next.store.update(page_id, |node| { node.children.pop(); }).ok_or_else(stale)?;
        next.store.remove(id).ok_or_else(stale)?;
        next.derived = None;
        self.commit_scoped(next, scope);
        // The complete change is a single deletion. Avoid rebuilding the
        // full parent index just to retire a single handle.
        if let Some(raw) = self.handle_by_id.remove(id) {
            self.nodes.free(Handle::from_raw(raw));
        }
        Ok(())
    }

    fn replace_document_with_scope(
        &mut self,
        document_json: &str,
        explicit: Option<EditScope>,
    ) -> Result<u64, Error> {
        let scope = self.authorize_write(self.scope_for_commit(explicit)?)?;
        #[cfg(not(target_arch = "wasm32"))]
        let mut next: Document = crate::scene_store::parse_json_str(document_json)
            .map_err(|e| Error::Json(e.to_string()))?;
        #[cfg(target_arch = "wasm32")]
        let mut next: Document =
            serde_json::from_str(document_json).map_err(|e| Error::Json(e.to_string()))?;
        // Appends change page metadata and therefore use whole-document replace.
        // Preserve equal nodes across these revisions instead of retaining a new
        // deep node graph for every undo entry. A different document never borrows
        // the previous document's allocations, even if its IDs/content coincide.
        let nodes = std::mem::take(&mut next.nodes);
        let store = if next.id == self.base.id {
            self.store.replacing_nodes(nodes, document_json)
        } else {
            NodeStore::from_owned_json_nodes(nodes, document_json)
        };
        let snapshot = GraphSnapshot {
            base: Arc::new(next),
            store,
            derived: None,
            edit_source: scope.source,
        };
        self.commit_scoped(snapshot, scope);
        self.retire_missing_handles();
        Ok(self.revision())
    }

    pub fn document_json(&self) -> String {
        crate::scene::wire_defaults::graph_json(&self.store.to_document(&self.base))
            .expect("document serializes")
    }

    // -- handle plumbing ----------------------------------------------------

    pub fn node_handle(&mut self, id: &str) -> u32 {
        if let Some(&raw) = self.handle_by_id.get(id) {
            let handle = Handle::from_raw(raw);
            if self.nodes.get(handle).is_some_and(|v| v == id) {
                return raw;
            }
            self.handle_by_id.remove(id);
        }
        let known = self.store.get(id).is_some() || self.derived().page_by_id.contains_key(id);
        if !known {
            return INVALID;
        }
        let raw = self.nodes.alloc(id.into()).raw();
        self.handle_by_id.insert(id.into(), raw);
        raw
    }

    fn node_id(&self, handle: u32) -> Result<&str, Error> {
        self.nodes
            .get(Handle::from_raw(handle))
            .map(|s| s.as_str())
            .ok_or(Error::UnknownHandle(handle))
    }

    pub fn node_exists(&self, handle: u32) -> bool {
        self.node_id(handle).is_ok()
    }

    pub fn node_id_string(&self, handle: u32) -> Result<String, Error> {
        Ok(self.node_id(handle)?.to_owned())
    }

    fn node(&self, handle: u32) -> Result<&Node, Error> {
        let id = self.node_id(handle)?;
        self.store.get(id).ok_or(Error::UnknownHandle(handle))
    }

    pub fn node_kind(&self, handle: u32) -> Result<String, Error> {
        let id = self.node_id(handle)?;
        if self.derived().page_by_id.contains_key(id) {
            return Ok("page".into());
        }
        Ok(self.node(handle)?.kind.clone())
    }

    pub fn node_name(&self, handle: u32) -> Result<String, Error> {
        let id = self.node_id(handle)?;
        if let Some(&index) = self.derived().page_by_id.get(id) {
            return Ok(self.base.pages[index].name.clone());
        }
        Ok(self.node(handle)?.name.clone())
    }

    pub fn node_children(&mut self, handle: u32) -> Result<Vec<u32>, Error> {
        let id = self.node_id(handle)?;
        let ids = if let Some(&index) = self.derived().page_by_id.get(id) {
            self.base.pages[index].children.clone()
        } else {
            self.node(handle)?.children.clone()
        };
        Ok(ids.iter().map(|id| self.node_handle(id)).collect())
    }

    pub fn node_parent(&mut self, handle: u32) -> Result<u32, Error> {
        let id = self.node_id(handle)?;
        let parent = self.derived().parents.get(id).cloned();
        Ok(parent.map(|id| self.node_handle(&id)).unwrap_or(INVALID))
    }

    /// Nearest page (canvas) ancestor, or the node itself when it is a page.
    pub fn find_containing_page(&mut self, handle: u32) -> Result<u32, Error> {
        let mut at = handle;
        let mut seen = std::collections::BTreeSet::new();
        while at != INVALID && seen.insert(at) {
            if self.node_kind(at)? == "page" {
                return Ok(at);
            }
            at = self.node_parent(at)?;
        }
        Ok(INVALID)
    }

    // -- reads ---------------------------------------------------------------

    pub fn node_transform(&self, handle: u32) -> Result<[f64; 6], Error> {
        Ok(self.node(handle)?.transform.0)
    }

    pub fn node_visible(&self, handle: u32) -> Result<bool, Error> {
        Ok(self.node(handle)?.visible)
    }

    pub fn node_opacity(&self, handle: u32) -> Result<f64, Error> {
        Ok(self.node(handle)?.opacity)
    }

    // -- atomic node edits ----------------------------------------------------

    fn apply(&mut self, ops: Vec<Op>) -> Result<(), Error> {
        self.apply_scoped(ops, None)
    }

    /// Commit one op batch under the resolved edit scope. Batches stage
    /// atomically: an `OpError` leaves the store, history and provenance
    /// untouched. `ignore_undo_redo` batches install without an undo entry
    /// but still invalidate the redo chain, like every other commit.
    fn apply_scoped(&mut self, ops: Vec<Op>, explicit: Option<EditScope>) -> Result<(), Error> {
        if ops.is_empty() {
            return Ok(());
        }
        let scope = self.authorize_write(self.scope_for_commit(explicit)?)?;
        let mut next = self.snapshot(scope.source);
        let mut removed = false;
        let mut structural = false;
        for op in ops {
            // Snapshot history already owns the pre-edit state. Removal also
            // requires an existing parent, a precondition of the op journal.
            if matches!(op, Op::RemoveNode { .. }) {
                op.invert_against(&next.store).map_err(Error::Op)?;
                removed = true;
                structural = true;
            } else if matches!(op, Op::InsertNode { .. }) {
                structural = true;
            }
            op.apply(&mut next.store).map_err(Error::Op)?;
        }
        if structural {
            next.derived = None;
        }
        self.commit_scoped(next, scope);
        if removed {
            self.retire_missing_handles();
        }
        Ok(())
    }

    /// Rust-native scoped commit face for hosts that prefer typed scopes over
    /// the JSON envelope.
    pub fn apply_ops_scoped(&mut self, ops: Vec<Op>, scope: EditScope) -> Result<(), Error> {
        self.apply_scoped(ops, Some(scope))
    }

    pub fn set_name(&mut self, handle: u32, name: &str) -> Result<(), Error> {
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::SetName {
            id,
            name: name.into(),
        }])
    }

    pub fn set_visible(&mut self, handle: u32, visible: bool) -> Result<(), Error> {
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::SetVisible { id, visible }])
    }

    pub fn set_opacity(&mut self, handle: u32, opacity: f64) -> Result<(), Error> {
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::SetOpacity { id, opacity }])
    }

    pub fn set_transform(&mut self, handle: u32, matrix: [f64; 6]) -> Result<(), Error> {
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::SetTransform { id, matrix }])
    }

    pub fn resize(&mut self, handle: u32, width: f64, height: f64) -> Result<(), Error> {
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::Resize { id, width, height }])
    }

    /// Uniform scale around the node origin: extent and translation scale,
    /// matching the editor's scale tool semantics.
    pub fn apply_scale_transform(&mut self, handle: u32, factor: f64) -> Result<(), Error> {
        if !(0.0..=1000.0).contains(&factor) || factor == 0. {
            return Err(Error::Protocol("scale factor out of range".into()));
        }
        let id = self.node_id(handle)?.to_owned();
        let node = self.store.get(&id).ok_or(Error::UnknownHandle(handle))?;
        let m = node.transform.0;
        let scaled = [
            m[0] * factor,
            m[1] * factor,
            m[2] * factor,
            m[3] * factor,
            m[4] * factor,
            m[5] * factor,
        ];
        self.apply(vec![Op::SetTransform { id, matrix: scaled }])
    }

    // -- facets ---------------------------------------------------------------

    pub fn facet_kinds(&self, handle: u32) -> Result<Vec<String>, Error> {
        let node = self.node(handle)?;
        Ok(facet::facets_for_kind(&node.kind)
            .into_iter()
            .filter(|kind| facet::facet_view(node, *kind).is_some())
            .map(|kind| kind.as_str().to_owned())
            .collect())
    }

    pub fn facet_json(&self, handle: u32, kind: &str) -> Result<Option<String>, Error> {
        let kind = FacetKind::from_str(kind).ok_or_else(|| Error::UnknownFacet(kind.into()))?;
        let node = self.node(handle)?;
        Ok(facet::facet_view(node, kind)
            .map(|facet| serde_json::to_string(&facet).expect("facet serializes")))
    }

    /// Capability discovery is distinct from the current optional facet value.
    pub fn facet_capabilities_json(&self, handle: u32) -> Result<String, Error> {
        serde_json::to_string(&facet::facet_capabilities(self.node(handle)?))
            .map_err(|e| Error::Json(e.to_string()))
    }

    pub fn apply_facet_json(&mut self, handle: u32, kind: &str, json: &str) -> Result<(), Error> {
        let kind_value =
            FacetKind::from_str(kind).ok_or_else(|| Error::UnknownFacet(kind.into()))?;
        let facet: Facet = serde_json::from_str(json).map_err(|e| Error::Json(e.to_string()))?;
        let id = self.node_id(handle)?.to_owned();
        self.apply(vec![Op::ApplyFacet {
            id,
            kind: kind_value.as_str().into(),
            facet,
        }])
    }

    // -- history ---------------------------------------------------------------

    pub fn undo(&mut self) -> Result<bool, Error> {
        if self.document_readonly {
            return Err(Error::Protocol(
                "write_in_readonly required while the document is read-only".into(),
            ));
        }
        let Some(previous) = self.undo.pop() else {
            return Ok(false);
        };
        // The state being left re-enters the redo stack tagged with the same
        // edit's source, so provenance survives undo/redo round trips.
        self.redo.push(self.snapshot(previous.edit_source));
        let same_handles =
            Arc::ptr_eq(&self.base, &previous.base) && self.store.shares_node_ids(&previous.store);
        self.install(previous);
        if !same_handles {
            self.retire_missing_handles();
        }
        Ok(true)
    }

    pub fn redo(&mut self) -> Result<bool, Error> {
        if self.document_readonly {
            return Err(Error::Protocol(
                "write_in_readonly required while the document is read-only".into(),
            ));
        }
        let Some(next) = self.redo.pop() else {
            return Ok(false);
        };
        self.undo.push(self.snapshot(next.edit_source));
        let same_handles =
            Arc::ptr_eq(&self.base, &next.base) && self.store.shares_node_ids(&next.store);
        self.install(next);
        if !same_handles {
            self.retire_missing_handles();
        }
        Ok(true)
    }

    pub fn undo_depth(&self) -> usize {
        self.undo.len()
    }
    pub fn redo_depth(&self) -> usize {
        self.redo.len()
    }

    /// Provenance of every undo entry, oldest first — the audit face for
    /// "which source class produced this batch" (AI/plugin review etc.).
    pub fn undo_edit_sources(&self) -> Vec<EditSource> {
        self.undo.iter().map(|entry| entry.edit_source).collect()
    }

    /// Provenance of every redo entry, oldest first.
    pub fn redo_edit_sources(&self) -> Vec<EditSource> {
        self.redo.iter().map(|entry| entry.edit_source).collect()
    }

    /// Scope of the most recent successful commit, including
    /// ignore-undo-redo commits that never entered the undo stack.
    pub fn last_commit_scope(&self) -> Option<EditScope> {
        self.last_scope
    }

    // -- ops transport ----------------------------------------------------------

    /// Submit an op batch. Accepts the back-compatible bare `[…]` array
    /// (default user scope) or an enveloped
    /// `{"ops":[…],"source":…,"ignoreUndoRedo":…,"writeInReadonly":…}`
    /// submission carrying edit provenance. Unknown source classes fail
    /// closed.
    pub fn apply_ops_json(&mut self, json: &str) -> Result<(), Error> {
        let trimmed = json.trim_start_matches([' ', '\t', '\n', '\r']);
        let (ops, scope) = match trimmed.as_bytes().first() {
            Some(b'[') => {
                let ops: Vec<Op> =
                    serde_json::from_str(json).map_err(|e| Error::Json(e.to_string()))?;
                (ops, None)
            }
            Some(b'{') => {
                let submission: OpsSubmission =
                    serde_json::from_str(json).map_err(|e| Error::Json(e.to_string()))?;
                let scope = EditScope {
                    source: submission.source.unwrap_or_default(),
                    ignore_undo_redo: submission.ignore_undo_redo,
                    write_in_readonly: submission.write_in_readonly,
                };
                (submission.ops, Some(scope))
            }
            _ => {
                serde_json::from_str::<serde::de::IgnoredAny>(json)
                    .map_err(|e| Error::Json(e.to_string()))?;
                return Err(Error::Protocol(
                    "ops submission must be an array or an envelope object".into(),
                ));
            }
        };
        self.apply_scoped(ops, scope)
    }

    pub fn ops_frame(&self, json: &str, revision: u64, lz4: bool) -> Result<Vec<u8>, Error> {
        let ops: Vec<Op> = serde_json::from_str(json).map_err(|e| Error::Json(e.to_string()))?;
        let compression = if lz4 {
            Compression::Lz4
        } else {
            Compression::None
        };
        let frame = protocol::encode_ops_frame(&ops, revision, compression);
        match frame {
            Frame::Binary { payload, .. } => Ok(payload),
            Frame::Text { .. } => unreachable!("ops frames are binary"),
        }
    }

    pub fn decode_ops_frame(&self, bytes: &[u8], lz4: bool) -> Result<(u64, String), Error> {
        let compression = if lz4 {
            Compression::Lz4
        } else {
            Compression::None
        };
        let frame = Frame::Binary {
            revision: 0,
            compression,
            payload: bytes.to_vec(),
        };
        let (revision, ops) =
            protocol::decode_ops_frame(&frame).map_err(|e| Error::Protocol(e.to_string()))?;
        let json = serde_json::to_string(&ops).map_err(|e| Error::Json(e.to_string()))?;
        Ok((revision, json))
    }

    // -- binary documents ---------------------------------------------------------

    pub fn export_binary(&self) -> Vec<u8> {
        crate::binfmt::encode(&self.store.to_document(&self.base))
    }

    pub fn import_binary(&mut self, bytes: &[u8]) -> Result<(), Error> {
        let scope = self.authorize_write(self.scope_for_commit(None)?)?;
        let mut document = crate::binfmt::decode(bytes).map_err(Error::Binary)?;
        let store = NodeStore::from_document(&document);
        document.nodes.clear();
        self.install(GraphSnapshot {
            base: Arc::new(document),
            store,
            derived: None,
            edit_source: scope.source,
        });
        self.retire_missing_handles();
        self.undo.clear();
        self.redo.clear();
        self.last_scope = Some(scope);
        Ok(())
    }

    // -- tiles ------------------------------------------------------------------

    pub fn level_for_zoom(zoom: f64) -> i32 {
        TileStack::level_for_zoom(zoom)
    }

    pub fn tile_handle(&mut self, level: i32, x: i32, y: i32) -> u32 {
        self.tiles.tile_handle(TileKey { level, x, y }).raw()
    }

    fn tile(&self, handle: u32) -> Result<&crate::tile_stack::TileState, Error> {
        self.tiles
            .get(Handle::from_raw(handle))
            .ok_or(Error::UnknownHandle(handle))
    }

    pub fn tile_viewport(&self, handle: u32) -> Result<Rect, Error> {
        Ok(self.tile(handle)?.viewport)
    }

    pub fn tile_scissor_for_clear(&self, handle: u32) -> Result<Rect, Error> {
        Ok(self.tile(handle)?.scissor_for_clear())
    }

    pub fn tile_uv_rect(&self, handle: u32) -> Result<[f64; 4], Error> {
        let uv = self.tile(handle)?.uv_space_rect();
        Ok([uv.u, uv.v, uv.du, uv.dv])
    }

    pub fn tile_needs_color_clear(&self, handle: u32) -> Result<bool, Error> {
        Ok(self.tile(handle)?.needs_color_clear())
    }

    pub fn tile_to_node(&self, level: i32, x: i32, y: i32) -> [f64; 9] {
        self.tiles.tile_to_node(TileKey { level, x, y })
    }

    pub fn tile_release(&mut self, handle: u32) -> bool {
        self.tiles.release(Handle::from_raw(handle))
    }

    /// Plan tiles covering a world-space rectangle at `level`; `pad` grows
    /// the rect in world units before snapping so effects that bleed past
    /// node bounds stay covered.
    pub fn tiles_for_rect(
        &mut self,
        level: i32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        pad: i32,
    ) -> Vec<u32> {
        let world = crate::tile_stack::Rect { x, y, w, h };
        self.tiles
            .tiles_for_rect(level, world, pad)
            .into_iter()
            .map(|key| self.tiles.tile_handle(key).raw())
            .collect()
    }
}

#[cfg(test)]
mod tests;
