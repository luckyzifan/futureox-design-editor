//! One resident derivation snapshot using the existing Document and resolvers.
//! Receipts fence delta application; unknown dependencies use the full path.
use crate::{
    components, curve_boolean, design_system,
    editing::DocumentPatch,
    font::Fonts,
    layout,
    scene::{Document, DocumentNodes, Node},
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
mod byte_ledger;
pub(crate) mod nested_drag;
mod pose;
mod topology;
#[cfg(any(test, target_arch = "wasm32"))]
mod warmup;
use topology::{
    ParentLookup, TopologyIndex, ancestors, borrowed_parents,
    connector_targets_transformed_subtree_scan,
};

pub(crate) struct Plan {
    pub instances: BTreeSet<String>,
    pub roots: BTreeSet<String>,
    pub pages: Option<Vec<crate::scene::Page>>,
}
fn transform_or_children_only(old: &Node, next: &Node) -> bool {
    let mut copy = old.clone();
    copy.transform = next.transform;
    copy.children = next.children.clone();
    copy == *next
}
fn pages_children_only(
    before: &[crate::scene::Page],
    raw: &serde_json::Value,
) -> Option<(Vec<crate::scene::Page>, BTreeSet<String>)> {
    let next: Vec<crate::scene::Page> = serde_json::from_value(raw.clone()).ok()?;
    if next.len() != before.len() {
        return None;
    }
    let mut changed = BTreeSet::new();
    for (old, new) in before.iter().zip(next.iter()) {
        let mut a = old.clone();
        a.children.clear();
        let mut b = new.clone();
        b.children.clear();
        if a != b {
            return None;
        }
        if old.children != new.children {
            let old_set: BTreeSet<_> = old.children.iter().cloned().collect();
            let new_set: BTreeSet<_> = new.children.iter().cloned().collect();
            changed.extend(old_set.symmetric_difference(&new_set).cloned());
        }
    }
    Some((next, changed))
}
fn blocks_scoped_always(n: &Node) -> bool {
    n.connector.is_some()
        || n.text_path.is_some()
        || n.repeat.is_some()
        || n.board.as_ref().is_some_and(|b| b.kind == "code-block")
        || n.instance
            .as_ref()
            .is_some_and(|i| !i.slot_contents.is_empty())
}
fn has_design_system_refs(n: &Node) -> bool {
    n.bindings
        .keys()
        .any(|k| crate::design_system::valid_property(k))
        || !n.style_refs.is_empty()
        || !n.variable_modes.is_empty()
}
fn has_component_defaults(n: &Node) -> bool {
    n.component
        .as_ref()
        .is_some_and(|c| !c.properties.is_empty() || !c.slots.is_empty())
}
fn subtree_has_connector(doc: &Document, root: &str) -> bool {
    let mut stack = vec![root];
    let mut visited = 0usize;
    while let Some(id) = stack.pop() {
        visited += 1;
        if visited > 20_000 {
            return true;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if node.connector.is_some() {
            return true;
        }
        stack.extend(node.children.iter().map(String::as_str));
    }
    false
}
pub(crate) fn plan(before: &Document, after: &Document) -> Result<Option<Plan>, String> {
    let patch = DocumentPatch::between(before, after).map_err(|e| e.to_string())?;
    plan_patch_with(before, &patch, None)
}
#[cfg(test)]
fn plan_patch(before: &Document, patch: &DocumentPatch) -> Result<Option<Plan>, String> {
    plan_patch_with(before, patch, None)
}
fn plan_patch_with(
    before: &Document,
    patch: &DocumentPatch,
    topology: Option<&TopologyIndex>,
) -> Result<Option<Plan>, String> {
    if !before.animations.is_empty() || patch.nodes.len() > 4096 {
        return Ok(None);
    }
    let (next_pages, page_topology) = if patch.fields.is_empty() {
        (None, BTreeSet::new())
    } else if patch.fields.len() == 1 && patch.fields.contains_key("pages") {
        let Some((pages, changed)) = pages_children_only(&before.pages, &patch.fields["pages"])
        else {
            return Ok(None);
        };
        (Some(pages), changed)
    } else {
        return Ok(None);
    };
    for (id, next) in &patch.nodes {
        let (Some(old), Some(next)) = (before.nodes.get(id), next) else {
            return Ok(None);
        };
        // Clearing a mode map removes the selection the scoped gate looks for, but
        // descendants were already resolved under it. Rebuild them on the full path.
        if old.variable_modes != next.variable_modes {
            return Ok(None);
        }
        if old.kind != next.kind
            || old.component != next.component
            || old.component_set != next.component_set
            || old.component_set_properties != next.component_set_properties
            || old.component_key != next.component_key
            || old.instance_origin != next.instance_origin
        {
            return Ok(None);
        }
    }
    if let Some(index) = topology {
        plan_patch_with_parents(before, patch, next_pages, page_topology, Some(index), index)
    } else {
        let parent = borrowed_parents(before);
        plan_patch_with_parents(before, patch, next_pages, page_topology, None, &parent)
    }
}
fn plan_patch_with_parents(
    before: &Document,
    patch: &DocumentPatch,
    next_pages: Option<Vec<crate::scene::Page>>,
    page_topology: BTreeSet<String>,
    topology: Option<&TopologyIndex>,
    parent: &impl ParentLookup,
) -> Result<Option<Plan>, String> {
    let next = |id: &str| {
        patch
            .nodes
            .get(id)
            .and_then(Option::as_ref)
            .unwrap_or(&before.nodes[id])
    };
    // Cold connectors do not force a full resolve. An endpoint that names the
    // transformed subtree does: a parent pose moves every descendant, and a wire
    // aimed at one of them is not described by the patched id list. Patched nodes
    // and their ancestors keep the structural dependency gate; static style_refs,
    // bindings, and variable_modes on unmodified ancestors (or pure transform /
    // children-list moves) are already resolved in the resident model.
    for id in patch.nodes.keys() {
        let chain = ancestors(id, parent);
        for &anc in &chain {
            let node = next(anc);
            if blocks_scoped_always(node) {
                return Ok(None);
            }
            if let Some(Some(patched_node)) = patch.nodes.get(anc) {
                if has_design_system_refs(patched_node)
                    && !transform_or_children_only(&before.nodes[anc], patched_node)
                {
                    return Ok(None);
                }
            }
        }
    }
    let patched: BTreeSet<&str> = patch
        .nodes
        .keys()
        .chain(page_topology.iter())
        .map(String::as_str)
        .collect();
    let connector_blocked = match topology {
        Some(index) => index.connector_targets_transformed_subtree(before, &patched, true),
        None => connector_targets_transformed_subtree_scan(before, &patched, parent, true),
    };
    if connector_blocked {
        return Ok(None);
    }
    // An ordinary reparent/reorder affects both complete original root islands.
    // Parent lists (including page-root children) are explicit patch entries;
    // global validation below still rejects missing counterparts, duplicate
    // parents and cycles atomically. Component ownership/topology retains the
    // full resolver contract except when moving an intact standalone instance
    // between ordinary non-component containers.
    let mut topology_ids = page_topology.clone();
    for (id, next) in &patch.nodes {
        let next = next.as_ref().unwrap();
        let old = &before.nodes[id];
        if old.children != next.children {
            topology_ids.insert(id.clone());
            let a: BTreeSet<&str> = old.children.iter().map(String::as_str).collect();
            let b: BTreeSet<&str> = next.children.iter().map(String::as_str).collect();
            topology_ids.extend(a.symmetric_difference(&b).map(|s| (*s).to_owned()));
        }
    }
    for id in &topology_ids {
        if !before.nodes.contains_key(id) {
            return Ok(None);
        }
        let chain = ancestors(id, parent);
        let self_node = next(id);
        let standalone_moved_instance = self_node.instance.is_some()
            && self_node.instance_origin.is_none()
            && self_node.component.is_none()
            && !self_node.component_set
            && self_node.component_key.is_none()
            && patch
                .nodes
                .get(id)
                .and_then(Option::as_ref)
                .is_none_or(|n| n.children == before.nodes[id].children);
        for (idx, &anc) in chain.iter().enumerate() {
            let n = next(anc);
            if blocks_scoped_always(n) || !n.variable_modes.is_empty() {
                return Ok(None);
            }
            if idx == 0 && standalone_moved_instance {
                continue;
            }
            if n.component.is_some()
                || n.instance.is_some()
                || n.instance_origin.is_some()
                || n.component_set
                || n.component_key.is_some()
            {
                return Ok(None);
            }
        }
    }
    let mut definitions = BTreeSet::new();
    let mut instances = BTreeSet::new();
    let mut roots = page_topology;
    // A malformed partial reparent can temporarily make another island's child
    // reachable from a changed parent. Rollback must own that original island
    // too, before any mutable validation starts.
    for id in &topology_ids {
        if let Some(&root) = ancestors(id, parent).last() {
            roots.insert(root.to_owned());
        }
        let n = next(id);
        if n.instance.is_some() {
            instances.insert(
                n.instance_origin
                    .as_ref()
                    .map_or_else(|| id.clone(), |o| o.owner.clone()),
            );
        }
    }
    for id in patch.nodes.keys() {
        let chain = ancestors(id, parent);
        if let Some(&root) = chain.last() {
            roots.insert(root.to_owned());
        }
        for anc in chain {
            let n = next(anc);
            if n.component.is_some() {
                definitions.insert(anc.to_owned());
            }
            if n.instance.is_some() {
                instances.insert(
                    n.instance_origin
                        .as_ref()
                        .map_or_else(|| anc.to_owned(), |o| o.owner.clone()),
                );
            }
            if let Some(origin) = &n.instance_origin {
                instances.insert(origin.owner.clone());
            }
        }
    }
    if !definitions.is_empty() {
        for depth in 0..=32 {
            let count = definitions.len();
            // The resident links cover the previous revision. Include patched
            // rows too so swapping a master in this same transaction is seen.
            // Re-check the new target below before expanding any island.
            let candidates: BTreeSet<_>;
            let visit: Box<dyn Iterator<Item = &String> + '_> = if let Some(index) = topology {
                candidates = definitions.iter().flat_map(|master| index.instances_of(master))
                    .chain(patch.nodes.keys()).collect();
                Box::new(candidates.iter().copied())
            } else {
                Box::new(before.nodes.keys())
            };
            for id in visit {
                let n = next(id);
                if n.instance
                    .as_ref()
                    .is_some_and(|i| definitions.contains(&i.component_id))
                {
                    instances.insert(
                        n.instance_origin
                            .as_ref()
                            .map_or_else(|| id.clone(), |o| o.owner.clone()),
                    );
                    for ancestor in ancestors(id, parent) {
                        if next(ancestor).component.is_some() {
                            definitions.insert(ancestor.to_owned());
                        }
                    }
                }
            }
            if definitions.len() == count {
                break;
            }
            if depth == 32 {
                return Ok(None);
            }
        }
    }
    if !instances.is_empty() {
        // Definition defaults/slots and ancestor variable modes can rewrite expanded
        // instance subtrees; retain the full path whenever instances will re-expand
        // from such a definition or mode scope.
        if definitions
            .iter()
            .any(|id| has_component_defaults(next(id)))
        {
            return Ok(None);
        }
        for id in patch.nodes.keys() {
            if ancestors(id, parent)
                .iter()
                .any(|&anc| !next(anc).variable_modes.is_empty())
            {
                return Ok(None);
            }
        }
    }
    for id in &instances {
        if !before.nodes.contains_key(id) {
            return Ok(None);
        }
        if subtree_has_connector(before, id)
            || next(id)
                .instance
                .as_ref()
                .is_some_and(|i| subtree_has_connector(before, &i.component_id))
        {
            return Ok(None);
        }
        if let Some(&root) = ancestors(id, parent).last() {
            roots.insert(root.to_owned());
        }
    }
    Ok(Some(Plan {
        instances,
        roots,
        pages: next_pages,
    }))
}
pub(crate) fn resolve_plan(doc: &mut Document, fonts: &Fonts, plan: &Plan) -> Result<(), String> {
    resolve_scoped(doc, fonts, plan, None)
}
fn resolve_scoped(
    doc: &mut Document,
    fonts: &Fonts,
    plan: &Plan,
    source_bytes: Option<usize>,
) -> Result<(), String> {
    resolve_scoped_model(doc, fonts, plan, source_bytes)?;
    doc.validate()
}
fn resolve_scoped_model(
    doc: &mut Document,
    fonts: &Fonts,
    plan: &Plan,
    source_bytes: Option<usize>,
) -> Result<(), String> {
    // plan_patch rejects all bindings/styles/modes and definition defaults.
    // Resolving authored bindings therefore has no work and must not walk cold
    // islands (or multiply unrelated Boolean children by an identity resize).
    // plan_patch also excludes definition defaults/slots and cross-root modes.
    // An empty instance set has no component work, even if cold islands contain
    // components. Avoid their global validation/maps and two JSON budget walks.
    if !plan.instances.is_empty() {
        components::resolve_roots_budgeted(doc, Some(&plan.instances), source_bytes)?;
    }
    layout::resolve_roots(doc, fonts, Some(&plan.roots))?;
    curve_boolean::resolve_roots(doc, fonts, Some(&plan.roots))?;
    if source_bytes.is_none() {
        components::check_budget(doc)?;
    }
    Ok(())
}
fn resolve_full(doc: &mut Document, fonts: &Fonts) -> Result<Option<byte_ledger::Ledger>, String> {
    resolve_definitions(doc)?;
    resolve_geometry(doc, fonts)?;
    certify_resolved(doc)
}
fn resolve_definitions(doc: &mut Document) -> Result<(), String> {
    design_system::resolve_authored(doc)?;
    components::resolve(doc)
}
fn resolve_geometry(doc: &mut Document, fonts: &Fonts) -> Result<(), String> {
    layout::resolve(doc, fonts)?;
    curve_boolean::resolve_with_fonts(doc, fonts)
}
fn certify_resolved(doc: &mut Document) -> Result<Option<byte_ledger::Ledger>, String> {
    // Reuse the exact count we need for future edits. Oversize documents
    // go through the original check for its component-specific error.
    let ledger = byte_ledger::Ledger::new(doc)?;
    if ledger.as_ref().is_none_or(|l| l.bytes() > crate::capacity::document_byte_limit()) {
        components::check_budget(doc)?;
    }
    doc.validate()?;
    Ok(ledger)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    scoped: bool,
    instance_roots: usize,
    layout_roots: usize,
    total_nodes: usize,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pose: bool,
}
#[derive(Serialize)]
struct Reply<'a> {
    nodes: BTreeMap<&'a str, &'a Node>,
    removed: Vec<String>,
    receipt: u32,
    stats: Stats,
}
#[derive(Default)]
pub struct State {
    #[cfg(any(test, target_arch = "wasm32"))]
    warmup: Option<Box<warmup::Pending>>,
    #[cfg(any(test, target_arch = "wasm32"))]
    warmup_serial: u32,
    document: Option<Document>,
    receipt: u32,
    ledger: Option<byte_ledger::Ledger>,
    topology: Option<TopologyIndex>,
    font_stamp: Option<crate::font::FontSourceStamp>,
    pose_scratch: (Vec<u8>, Vec<u8>),
}
impl State {
    pub fn clear(&mut self) {
        #[cfg(any(test, target_arch = "wasm32"))]
        { self.warmup = None; }
        self.document = None;
        self.ledger = None;
        self.topology = None;
        self.font_stamp = None;
        self.pose_scratch = (Vec::new(), Vec::new());
        self.receipt = self.receipt.saturating_add(1);
    }
    fn finish(
        &mut self,
        before: &DocumentNodes,
        doc: Document,
        scope: Option<&Plan>,
        ledger: Option<byte_ledger::Ledger>,
    ) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let reply = Reply {
            nodes: doc
                .nodes
                .iter()
                .filter(|(id, n)| !doc.nodes.ptr_eq_node(before, id) && before.get(*id) != Some(*n))
                .map(|(id, n)| (id.as_str(), n))
                .collect(),
            removed: before.keys()
                .filter(|id| !doc.nodes.contains_key(*id))
                .cloned()
                .collect(),
            receipt,
            stats: Stats {
                scoped: scope.is_some(),
                instance_roots: scope.map_or(0, |p| p.instances.len()),
                layout_roots: scope.map_or(doc.pages.iter().map(|p| p.children.len()).sum(), |p| {
                    p.roots.len()
                }),
                total_nodes: doc.nodes.len(),
                pose: false,
            },
        };
        let encoded = serde_json::to_string(&reply).map_err(|e| e.to_string())?;
        let topology = TopologyIndex::new(&doc);
        self.document = Some(doc);
        self.receipt = receipt;
        self.ledger = ledger;
        self.topology = Some(topology);
        Ok(encoded)
    }
    pub fn full(&mut self, json: &str, fonts: &Fonts) -> Result<String, String> {
        self.full_for_page(json, fonts, None)
    }
    pub fn full_for_page(
        &mut self,
        json: &str,
        fonts: &Fonts,
        page: Option<&str>,
    ) -> Result<String, String> {
        crate::capacity::check_document_bytes(json.len())?;
        let mut doc: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
        doc.validate()?;
        let stamp = fonts.source_stamp();
        doc.nodes.share();
        let before = doc.nodes.clone();
        let fonts = fonts.with_resources(&doc.fonts)?;
        let ledger = if let Some(scope) = page.and_then(|p| crate::page_scope::for_shared_document(&doc, p)) {
            crate::page_scope::prepare(&mut doc, &fonts, &scope)?;
            byte_ledger::Ledger::new(&doc)?
        } else {
            resolve_full(&mut doc, &fonts)?
        };
        let result = self.finish(&before, doc, None, ledger);
        if result.is_ok() {
            self.font_stamp = Some(stamp)
        }
        result
    }
    pub fn patch(&mut self, json: &str, receipt: u32, fonts: &Fonts) -> Result<String, String> {
        self.patch_mode(json, receipt, fonts, false)
    }
    pub fn patch_pose(
        &mut self,
        json: &str,
        receipt: u32,
        fonts: &Fonts,
    ) -> Result<String, String> {
        self.patch_mode(json, receipt, fonts, true)
    }
    /// Declining this proof leaves normalization/full resolution with the caller.
    /// No caller hint substitutes for the private receipt, node or font checks.
    pub fn try_pose(
        &mut self,
        json: &str,
        receipt: u32,
        fonts: &Fonts,
    ) -> Result<Option<String>, String> {
        let Some(previous) = self.document.as_ref().filter(|_| receipt == self.receipt) else {
            return Err(crate::error_codes::DERIVED_STATE_STALE.into());
        };
        crate::capacity::check_document_bytes(json.len())?;
        if self.ledger.is_none() || self.font_stamp.as_ref() != Some(&fonts.source_stamp()) {
            return Ok(None);
        }
        let patch: DocumentPatch = serde_json::from_str(json).map_err(|e| e.to_string())?;
        if !pose::eligible_with(
            previous,
            &patch,
            self.topology.as_ref(),
            &mut self.pose_scratch,
        )? {
            return Ok(None);
        }
        self.apply_pose(patch).map(Some)
    }
    fn patch_mode(
        &mut self,
        json: &str,
        receipt: u32,
        fonts: &Fonts,
        allow_pose: bool,
    ) -> Result<String, String> {
        let Some(previous) = self.document.as_ref().filter(|_| receipt == self.receipt) else {
            return Err(crate::error_codes::DERIVED_STATE_STALE.into());
        };
        crate::capacity::check_document_bytes(json.len())?;
        let patch: DocumentPatch = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let same_fonts = self.font_stamp.as_ref() == Some(&fonts.source_stamp());
        if !same_fonts {
            self.font_stamp = None;
        }
        if allow_pose
            && same_fonts
            && self.ledger.is_some()
            && pose::eligible_with(
                previous,
                &patch,
                self.topology.as_ref(),
                &mut self.pose_scratch,
            )?
        {
            return self.apply_pose(patch);
        }
        if same_fonts
            && self.ledger.is_some()
            && is_pure_reorder(previous, &patch, self.topology.as_ref())
        {
            return self.apply_reorder(patch);
        }
        if let Some(scope) = plan_patch_with(previous, &patch, self.topology.as_ref())? {
            return self.patch_scoped(patch, scope, fonts);
        }
        let mut doc = patch.apply(previous).map_err(|e| e.to_string())?;
        let scope = plan(previous, &doc)?;
        doc.nodes.share();
        let before = doc.nodes.clone();
        let fonts = fonts.with_resources(&doc.fonts)?;
        let ledger = if let Some(scope) = &scope {
            resolve_plan(&mut doc, &fonts, scope)?;
            byte_ledger::Ledger::new(&doc)?
        } else {
            resolve_full(&mut doc, &fonts)?
        };
        self.finish(&before, doc, scope.as_ref(), ledger)
    }
    fn patch_scoped(
        &mut self,
        patch: DocumentPatch,
        scope: Plan,
        fonts: &Fonts,
    ) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let previous = self.document.as_ref().unwrap();
        let pages_changed = scope.pages.is_some();
        let nested_translation = !pages_changed
            && nested_drag::translation_with(previous, &patch, self.topology.as_ref()).is_some();
        if nested_translation {
            return self.apply_nested_translation_scoped(patch, &scope);
        }
        let fonts = fonts.with_resources(&previous.fonts)?;
        fn collect(doc: &Document, roots: &BTreeSet<String>) -> BTreeSet<String> {
            let mut result = BTreeSet::new();
            let mut stack: Vec<_> = roots.iter().cloned().collect();
            while let Some(id) = stack.pop() {
                if result.insert(id.clone()) {
                    if let Some(n) = doc.nodes.get(&id) {
                        stack.extend(n.children.iter().cloned());
                    }
                }
            }
            result
        }
        // Only complete affected islands are copied for rollback. Font/image payloads
        // and cold nodes keep their original resident allocation. Global validation
        // and byte admission still run before committing the next receipt.
        let backup_pages = scope.pages.as_ref().map(|_| previous.pages.clone());
        let ids = collect(previous, &scope.roots);
        let backup: BTreeMap<_, _> = ids
            .iter()
            .map(|id| (id.clone(), previous.nodes[id].clone()))
            .collect();
        let mut doc = self.document.take().unwrap();
        if let Some(next_pages) = scope.pages.clone() {
            doc.pages = next_pages;
        }
        for (id, node) in &patch.nodes {
            doc.nodes.insert(id.clone(), node.as_ref().unwrap().clone());
        }
        let mut ledger_update = None;
        let mut affected_nodes = None;
        let result = (|| {
            let changed = patch.nodes.keys().cloned().collect();
            doc.validate_scoped_edit(&changed)?;
            let source_bytes = if let Some(ledger) = &self.ledger {
                Some(
                    ledger
                        .prepare_with_pages(&doc, &changed, pages_changed)?
                        .bytes(),
                )
            } else {
                crate::capacity::check_document_bytes(
                    crate::editing::serialized_document_size(&doc).map_err(|e| e.to_string())?,
                )?;
                None
            };
            resolve_scoped_model(&mut doc, &fonts, &scope, source_bytes)?;
            let current = collect(&doc, &scope.roots);
            let affected: BTreeSet<String> = ids.union(&current).cloned().collect();
            doc.validate_scoped_edit(&affected)?;
            if let Some(ledger) = &self.ledger {
                ledger_update = Some(ledger.prepare_with_pages(&doc, &affected, pages_changed)?);
            }
            affected_nodes = Some(affected);
            let candidate = |id: &str| {
                patch
                    .nodes
                    .get(id)
                    .and_then(Option::as_ref)
                    .or_else(|| backup.get(id))
            };
            let reply = Reply {
                nodes: current
                    .iter()
                    .filter_map(|id| {
                        doc.nodes
                            .get(id)
                            .filter(|n| candidate(id) != Some(*n))
                            .map(|n| (id.as_str(), n))
                    })
                    .collect(),
                removed: ids
                    .iter()
                    .filter(|id| !doc.nodes.contains_key(*id))
                    .cloned()
                    .collect(),
                receipt,
                stats: Stats {
                    scoped: true,
                    instance_roots: scope.instances.len(),
                    layout_roots: scope.roots.len(),
                    total_nodes: doc.nodes.len(),
                    pose: false,
                },
            };
            serde_json::to_string(&reply).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            for id in collect(&doc, &scope.roots) {
                doc.nodes.remove(&id);
            }
            doc.nodes.extend(backup);
            if let Some(pages) = backup_pages {
                doc.pages = pages;
            }
        } else {
            if let (Some(ledger), Some(update)) = (&mut self.ledger, ledger_update) {
                if !ledger.commit(update) {
                    self.ledger = None;
                }
            }
            if let (Some(topology), Some(affected)) = (&mut self.topology, &affected_nodes) {
                topology.apply_scoped_diff(&backup, &doc, affected);
                #[cfg(test)]
                topology.assert_matches(&doc);
            }
            self.receipt = receipt;
        }
        self.document = Some(doc);
        result
    }

    /// Fast path for a proven nested-instance translation override: only the
    /// patched owner/instance nodes change, so backup, validation, and exact
    /// JSON byte accounting touch `O(|patch|)` nodes instead of the entire island.
    fn apply_nested_translation_scoped(
        &mut self,
        patch: DocumentPatch,
        scope: &Plan,
    ) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let mut doc = self.document.take().unwrap();
        let changed: BTreeSet<String> = patch.nodes.keys().cloned().collect();
        let backup: Vec<(String, Node)> = patch
            .nodes
            .keys()
            .map(|id| (id.clone(), doc.nodes[id].clone()))
            .collect();
        for (id, node) in patch.nodes {
            doc.nodes.insert(id, node.unwrap());
        }
        let mut ledger_update = None;
        let result = (|| {
            doc.validate_scoped_edit(&changed)?;
            #[cfg(test)]
            nested_drag::FAST_DERIVATION.with(|count| count.set(count.get().saturating_add(1)));
            // The materialized instances already carry this translation. Variant
            // selection, property values and every other override stay put, so
            // expanding the owner again would rebuild the same nested tree.
            if let Some(ledger) = &self.ledger {
                ledger_update = Some(ledger.prepare(&doc, &changed)?);
            } else {
                components::check_budget(&doc)?;
            }
            let reply = Reply {
                nodes: BTreeMap::new(),
                removed: Vec::new(),
                receipt,
                stats: Stats {
                    scoped: true,
                    instance_roots: scope.instances.len(),
                    layout_roots: scope.roots.len(),
                    total_nodes: doc.nodes.len(),
                    pose: false,
                },
            };
            serde_json::to_string(&reply).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            doc.nodes.extend(backup);
        } else {
            if let (Some(ledger), Some(update)) = (&mut self.ledger, ledger_update) {
                if !ledger.commit(update) {
                    self.ledger = None;
                }
            }
            #[cfg(test)]
            if let Some(topology) = &self.topology {
                topology.assert_matches(&doc);
            }
            self.receipt = receipt;
        }
        self.document = Some(doc);
        result
    }

    fn apply_pose(&mut self, patch: DocumentPatch) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let doc = self.document.as_mut().unwrap();
        // All non-transform fields and all graph/reference edges equal the validated
        // resident model. Still run the original node-body validation and exact byte
        // ledger; publication remains atomic and receipt-owned.
        doc.validate_nodes(
            patch
                .nodes
                .iter()
                .map(|(id, node)| (id, node.as_ref().unwrap())),
        )?;
        let changed = patch.nodes.keys().cloned().collect();
        let backup: Vec<_> = patch
            .nodes
            .keys()
            .map(|id| (id.clone(), doc.nodes[id].clone()))
            .collect();
        for (id, node) in patch.nodes {
            doc.nodes.insert(id, node.unwrap());
        }
        let result = (|| {
            let update = self.ledger.as_ref().unwrap().prepare(doc, &changed)?;
            let reply = Reply {
                nodes: BTreeMap::new(),
                removed: Vec::new(),
                receipt,
                stats: Stats {
                    scoped: true,
                    instance_roots: 0,
                    layout_roots: 0,
                    total_nodes: doc.nodes.len(),
                    pose: true,
                },
            };
            let encoded = serde_json::to_string(&reply).map_err(|e| e.to_string())?;
            Ok((update, encoded))
        })();
        match result {
            Ok((update, encoded)) => {
                if !self.ledger.as_mut().unwrap().commit(update) {
                    self.ledger = None;
                }
                #[cfg(test)]
                if let Some(topology) = &self.topology {
                    topology.assert_matches(doc);
                }
                self.receipt = receipt;
                Ok(encoded)
            }
            Err(error) => {
                doc.nodes.extend(backup);
                Err(error)
            }
        }
    }
    fn apply_reorder(&mut self, patch: DocumentPatch) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let doc = self.document.as_mut().unwrap();
        if let Some(pages_val) = patch.fields.get("pages") {
            let pages: Vec<crate::scene::Page> =
                serde_json::from_value(pages_val.clone()).map_err(|e| e.to_string())?;
            let reply = Reply {
                nodes: BTreeMap::new(),
                removed: Vec::new(),
                receipt,
                stats: Stats {
                    scoped: true,
                    instance_roots: 0,
                    layout_roots: 0,
                    total_nodes: doc.nodes.len(),
                    pose: false,
                },
            };
            let encoded = serde_json::to_string(&reply).map_err(|e| e.to_string())?;
            doc.pages = pages;
            #[cfg(test)]
            if let Some(topology) = &self.topology {
                topology.assert_matches(doc);
            }
            self.receipt = receipt;
            return Ok(encoded);
        }
        let (id, node) = patch.nodes.into_iter().next().unwrap();
        let node = node.unwrap();
        let backup = doc.nodes[&id].clone();
        doc.nodes.insert(id.clone(), node);
        let reply = Reply {
            nodes: BTreeMap::new(),
            removed: Vec::new(),
            receipt,
            stats: Stats {
                scoped: true,
                instance_roots: 0,
                layout_roots: 0,
                total_nodes: doc.nodes.len(),
                pose: false,
            },
        };
        match serde_json::to_string(&reply).map_err(|e| e.to_string()) {
            Ok(encoded) => {
                #[cfg(test)]
                if let Some(topology) = &self.topology {
                    topology.assert_matches(doc);
                }
                self.receipt = receipt;
                Ok(encoded)
            }
            Err(error) => {
                doc.nodes.insert(id, backup);
                Err(error)
            }
        }
    }
}

fn reorder_ancestors_blocked(previous: &Document, id: &str, parents: &impl ParentLookup) -> bool {
    ancestors(id, parents).iter().any(|&anc| {
        let n = &previous.nodes[anc];
        n.component.is_some()
            || n.component_set
            || n.boolean_operation.is_some()
            || n.repeat.is_some()
    })
}

fn is_pure_reorder(
    previous: &Document,
    patch: &DocumentPatch,
    topology: Option<&TopologyIndex>,
) -> bool {
    if !previous.animations.is_empty() {
        return false;
    }
    if patch.fields.len() == 1 && patch.fields.contains_key("pages") && patch.nodes.is_empty() {
        let Ok(pages) =
            serde_json::from_value::<Vec<crate::scene::Page>>(patch.fields["pages"].clone())
        else {
            return false;
        };
        if pages.len() != previous.pages.len() {
            return false;
        }
        let mut changed = false;
        for (bp, ap) in previous.pages.iter().zip(&pages) {
            if bp.id != ap.id
                || bp.name != ap.name
                || bp.background != ap.background
                || bp.guides != ap.guides
            {
                return false;
            }
            if bp.children == ap.children {
                continue;
            }
            if crate::dirty_region::displaced_child_permutation_ids(&bp.children, &ap.children)
                .is_none()
            {
                return false;
            }
            changed = true;
        }
        return changed;
    }
    if !patch.fields.is_empty() || patch.nodes.len() != 1 {
        return false;
    }
    let Some((id, Some(next))) = patch.nodes.first_key_value() else {
        return false;
    };
    let Some(old) = previous.nodes.get(id) else {
        return false;
    };
    if old.children == next.children
        || old
            .layout
            .as_ref()
            .is_some_and(|l| l.mode != crate::layout::Flow::None)
        || next
            .layout
            .as_ref()
            .is_some_and(|l| l.mode != crate::layout::Flow::None)
        || crate::sketch_smart_layout::has_model(previous, old)
        || old.boolean_operation.is_some()
        || old.component.is_some()
        || old.component_set
        || old.instance.is_some()
        || old.instance_origin.is_some()
        || crate::dirty_region::displaced_child_permutation_ids(&old.children, &next.children)
            .is_none()
    {
        return false;
    }
    let blocked = match topology {
        Some(index) => reorder_ancestors_blocked(previous, id, index),
        None => {
            let parent = borrowed_parents(previous);
            reorder_ancestors_blocked(previous, id, &parent)
        }
    };
    if blocked {
        return false;
    }
    let mut probe = old.clone();
    probe.children = next.children.clone();
    &probe == next
}

#[cfg(test)]
mod tests;
