//! One resident derivation snapshot using the existing Document and resolvers.
//! Receipts fence delta application; unknown dependencies use the full path.
use crate::{
    components, curve_boolean, design_system,
    editing::DocumentPatch,
    font::Fonts,
    layout,
    scene::{Document, Node},
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
mod byte_ledger;
pub(crate) mod nested_drag;
mod pose;

pub(crate) struct Plan {
    pub instances: BTreeSet<String>,
    pub roots: BTreeSet<String>,
    pub pages: Option<Vec<crate::scene::Page>>,
}
fn parents(doc: &Document) -> BTreeMap<String, String> {
    doc.nodes
        .iter()
        .flat_map(|(id, n)| n.children.iter().map(move |c| (c.clone(), id.clone())))
        .collect()
}
fn ancestors(id: &str, parents: &BTreeMap<String, String>) -> Vec<String> {
    let mut out = vec![id.to_owned()];
    while let Some(p) = parents.get(out.last().unwrap()) {
        out.push(p.clone());
    }
    out
}
/// True when a connector endpoint is a patched id or a descendant of one.
/// `patched` alone misses a wire whose endpoint names a child of the transformed node.
fn connector_targets_transformed_subtree(
    doc: &Document,
    patched: &BTreeSet<&str>,
    parents: &BTreeMap<String, String>,
) -> bool {
    if patched.is_empty() {
        return false;
    }
    doc.nodes.values().any(|node| {
        node.connector.as_ref().is_some_and(|connector| {
            endpoint_in_transformed_subtree(&node.id, patched, parents)
                || [
                    connector.from.node_id.as_deref(),
                    connector.to.node_id.as_deref(),
                ]
                .into_iter()
                .flatten()
                .any(|target| endpoint_in_transformed_subtree(target, patched, parents))
        })
    })
}
fn endpoint_in_transformed_subtree(
    start: &str,
    patched: &BTreeSet<&str>,
    parents: &BTreeMap<String, String>,
) -> bool {
    let mut id = start.to_owned();
    let mut seen = BTreeSet::new();
    loop {
        if patched.contains(id.as_str()) {
            return true;
        }
        if !seen.insert(id.clone()) {
            return true;
        }
        match parents.get(&id) {
            Some(parent) => id.clone_from(parent),
            None => return false,
        }
    }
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
pub(crate) fn plan(before: &Document, after: &Document) -> Result<Option<Plan>, String> {
    let patch = DocumentPatch::between(before, after).map_err(|e| e.to_string())?;
    plan_patch(before, &patch)
}
fn plan_patch(before: &Document, patch: &DocumentPatch) -> Result<Option<Plan>, String> {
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
    let next = |id: &str| {
        patch
            .nodes
            .get(id)
            .and_then(Option::as_ref)
            .unwrap_or(&before.nodes[id])
    };
    let parent = parents(before);
    // Cold connectors do not force a full resolve. An endpoint that names the
    // transformed subtree does: a parent pose moves every descendant, and a wire
    // aimed at one of them is not described by the patched id list. Patched nodes
    // and their ancestors keep the structural dependency gate; static style_refs,
    // bindings, and variable_modes on unmodified ancestors (or pure transform /
    // children-list moves) are already resolved in the resident model.
    for id in patch.nodes.keys() {
        let chain = ancestors(id, &parent);
        for anc in &chain {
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
    let patched: BTreeSet<&str> = patch.nodes.keys().map(String::as_str).collect();
    if connector_targets_transformed_subtree(before, &patched, &parent) {
        return Ok(None);
    }
    // An ordinary reparent/reorder affects both complete original root islands.
    // Parent lists (including page-root children) are explicit patch entries;
    // global validation below still rejects missing counterparts, duplicate
    // parents and cycles atomically. Component ownership/topology retains the
    // full resolver contract except when moving an intact standalone instance
    // between ordinary non-component containers.
    let mut topology = page_topology.clone();
    for (id, next) in &patch.nodes {
        let next = next.as_ref().unwrap();
        let old = &before.nodes[id];
        if old.children != next.children {
            topology.insert(id.clone());
            let a: BTreeSet<_> = old.children.iter().cloned().collect();
            let b: BTreeSet<_> = next.children.iter().cloned().collect();
            topology.extend(a.symmetric_difference(&b).cloned());
        }
    }
    for id in &topology {
        if !before.nodes.contains_key(id) {
            return Ok(None);
        }
        let chain = ancestors(id, &parent);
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
        for (idx, anc) in chain.iter().enumerate() {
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
    for id in &topology {
        if let Some(root) = ancestors(id, &parent).last() {
            roots.insert(root.clone());
        }
        let n = next(id);
        if n.instance.is_some() {
            instances.insert(
                n.instance_origin
                    .as_ref()
                    .map_or(id.clone(), |o| o.owner.clone()),
            );
        }
    }
    for id in patch.nodes.keys() {
        let chain = ancestors(id, &parent);
        if let Some(root) = chain.last() {
            roots.insert(root.clone());
        }
        for id in chain {
            let n = next(&id);
            if n.component.is_some() {
                definitions.insert(id.clone());
            }
            if n.instance.is_some() {
                instances.insert(
                    n.instance_origin
                        .as_ref()
                        .map_or(id.clone(), |o| o.owner.clone()),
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
            for id in before.nodes.keys() {
                let n = next(id);
                if n.instance
                    .as_ref()
                    .is_some_and(|i| definitions.contains(&i.component_id))
                {
                    instances.insert(
                        n.instance_origin
                            .as_ref()
                            .map_or(id.clone(), |o| o.owner.clone()),
                    );
                    for ancestor in ancestors(id, &parent) {
                        if next(&ancestor).component.is_some() {
                            definitions.insert(ancestor);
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
            if ancestors(id, &parent)
                .iter()
                .any(|anc| !next(anc).variable_modes.is_empty())
            {
                return Ok(None);
            }
        }
    }
    for id in &instances {
        if !before.nodes.contains_key(id) {
            return Ok(None);
        }
        if let Some(root) = ancestors(id, &parent).last() {
            roots.insert(root.clone());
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
fn resolve_full(doc: &mut Document, fonts: &Fonts) -> Result<(), String> {
    design_system::resolve_authored(doc)?;
    components::resolve(doc)?;
    layout::resolve(doc, fonts)?;
    curve_boolean::resolve_with_fonts(doc, fonts)?;
    components::check_budget(doc)?;
    doc.validate()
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
struct Reply {
    nodes: BTreeMap<String, Node>,
    removed: Vec<String>,
    receipt: u32,
    stats: Stats,
}
#[derive(Default)]
pub struct State {
    document: Option<Document>,
    receipt: u32,
    ledger: Option<byte_ledger::Ledger>,
    font_stamp: Option<crate::font::FontSourceStamp>,
}
impl State {
    pub fn clear(&mut self) {
        self.document = None;
        self.ledger = None;
        self.font_stamp = None;
        self.receipt = self.receipt.saturating_add(1);
    }
    fn finish(
        &mut self,
        before: &Document,
        doc: Document,
        scope: Option<&Plan>,
    ) -> Result<String, String> {
        let receipt = self
            .receipt
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        let reply = Reply {
            nodes: doc
                .nodes
                .iter()
                .filter(|(id, n)| before.nodes.get(*id) != Some(*n))
                .map(|(id, n)| (id.clone(), n.clone()))
                .collect(),
            removed: before
                .nodes
                .keys()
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
        let ledger = byte_ledger::Ledger::new(&doc)?;
        self.document = Some(doc);
        self.receipt = receipt;
        self.ledger = ledger;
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
        let before = doc.clone();
        let fonts = fonts.with_resources(&doc.fonts)?;
        if let Some(scope) = page.and_then(|p| crate::page_scope::for_shared_document(&doc, p)) {
            crate::page_scope::prepare(&mut doc, &fonts, &scope)?;
        } else {
            resolve_full(&mut doc, &fonts)?;
        }
        let result = self.finish(&before, doc, None);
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
        if !pose::eligible(previous, &patch)? {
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
        if allow_pose && same_fonts && self.ledger.is_some() && pose::eligible(previous, &patch)? {
            return self.apply_pose(patch);
        }
        if same_fonts && self.ledger.is_some() && self.is_pure_reorder(previous, &patch) {
            return self.apply_reorder(patch);
        }
        if let Some(scope) = plan_patch(previous, &patch)? {
            return self.patch_scoped(patch, scope, fonts);
        }
        let mut doc = patch.apply(previous).map_err(|e| e.to_string())?;
        let scope = plan(previous, &doc)?;
        let before = doc.clone();
        let fonts = fonts.with_resources(&doc.fonts)?;
        if let Some(scope) = &scope {
            resolve_plan(&mut doc, &fonts, scope)?
        } else {
            resolve_full(&mut doc, &fonts)?
        }
        self.finish(&before, doc, scope.as_ref())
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
        let pages_changed = scope.pages.is_some();
        let backup_pages = scope.pages.as_ref().map(|_| previous.pages.clone());
        let nested_translation =
            !pages_changed && nested_drag::translation(previous, &patch).is_some();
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
        let result = (|| {
            let changed = patch.nodes.keys().cloned().collect();
            doc.validate_scoped_edit(&changed)?;
            if nested_translation {
                #[cfg(test)]
                nested_drag::FAST_DERIVATION.with(|count| count.set(count.get().saturating_add(1)));
                // The materialized instances already carry this translation. Variant
                // selection, property values and every other override stay put, so
                // expanding the owner again would rebuild the same nested tree.
                if self.ledger.is_none() {
                    components::check_budget(&doc)?;
                }
            } else {
                let source_bytes = if let Some(ledger) = &self.ledger {
                    Some(
                        ledger
                            .prepare_with_pages(&doc, &changed, pages_changed)?
                            .bytes(),
                    )
                } else {
                    crate::capacity::check_document_bytes(
                        crate::editing::serialized_document_size(&doc)
                            .map_err(|e| e.to_string())?,
                    )?;
                    None
                };
                resolve_scoped_model(&mut doc, &fonts, &scope, source_bytes)?;
            }
            let current = collect(&doc, &scope.roots);
            let affected = ids.union(&current).cloned().collect();
            doc.validate_scoped_edit(&affected)?;
            if let Some(ledger) = &self.ledger {
                ledger_update = Some(ledger.prepare_with_pages(&doc, &affected, pages_changed)?);
            }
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
                            .map(|n| (id.clone(), n.clone()))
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
                self.receipt = receipt;
                Ok(encoded)
            }
            Err(error) => {
                doc.nodes.extend(backup);
                Err(error)
            }
        }
    }
    fn is_pure_reorder(&self, previous: &Document, patch: &DocumentPatch) -> bool {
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
        let parent = parents(previous);
        if ancestors(id, &parent).iter().any(|anc| {
            let n = &previous.nodes[anc];
            n.component.is_some()
                || n.component_set
                || n.boolean_operation.is_some()
                || n.repeat.is_some()
        }) {
            return false;
        }
        let mut probe = old.clone();
        probe.children = next.children.clone();
        &probe == next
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture() -> Document {
        serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"incremental components","pages":[{"id":"p","name":"p","background":"#ffffff","children":["a","b","ia","ib"]}],"nodes":{
  "a":{"id":"a","kind":"frame","width":100,"height":40,"component":{},"children":["a-child"]},
  "b":{"id":"b","kind":"frame","width":100,"height":40,"component":{},"children":["b-child"]},
  "a-child":{"id":"a-child","kind":"rectangle","width":80,"height":30,"fills":[{"kind":"solid","color":"#aabbcc"}]},
  "b-child":{"id":"b-child","kind":"rectangle","width":80,"height":30,"fills":[{"kind":"solid","color":"#ccbbaa"}]},
  "ia":{"id":"ia","kind":"frame","width":100,"height":40,"instance":{"componentId":"a"}},
  "ib":{"id":"ib","kind":"frame","width":100,"height":40,"instance":{"componentId":"b"}}}})).unwrap()
    }
    #[test]
    fn scoped_template_updates_match_full_and_leave_unrelated_instance_intact() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let before = state.document.clone().unwrap();
        let mut candidate = before.clone();
        candidate.nodes.get_mut("a-child").unwrap().fills[0].color = "#123456".into();
        let patch = DocumentPatch::between(&before, &candidate).unwrap();
        let receipt = state.receipt;
        let result: serde_json::Value = serde_json::from_str(
            &state
                .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(result["stats"]["scoped"], true);
        assert_eq!(result["stats"]["instanceRoots"], 1);
        assert_eq!(result["stats"]["layoutRoots"], 2);
        resolve_full(&mut candidate, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &candidate);
        assert_eq!(before.nodes["ib"], candidate.nodes["ib"]);
        assert_eq!(
            state.ledger.as_ref().unwrap().bytes(),
            serde_json::to_vec(state.document.as_ref().unwrap())
                .unwrap()
                .len()
        );
        assert_eq!(
            state.patch("{}", receipt, &fonts).unwrap_err(),
            "DERIVED_STATE_STALE"
        );
    }
    #[test]
    fn rejected_delta_is_atomic_and_font_reset_revokes_receipt() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let before = state.document.clone();
        let receipt = state.receipt;
        assert!(
            state
                .patch(r#"{"nodes":{"a-child":null},"fields":{}}"#, receipt, &fonts)
                .is_err()
        );
        assert_eq!(state.document, before);
        assert_eq!(state.receipt, receipt);
        state.clear();
        assert_eq!(
            state.patch("{}", receipt, &fonts).unwrap_err(),
            "DERIVED_STATE_STALE"
        );
    }
    #[test]
    fn root_metadata_and_topology_fall_back_to_full_semantics() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&fixture()).unwrap(), &fonts)
            .unwrap();
        let before = state.document.clone().unwrap();
        let mut after = before.clone();
        after.name = "renamed".into();
        let patch = DocumentPatch::between(&before, &after).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], false);
        resolve_full(&mut after, &fonts).unwrap();
        assert_eq!(state.document.as_ref(), Some(&after));
    }
    #[test]
    fn ordinary_island_edits_do_not_encode_cold_component_documents_again() {
        let fonts = Fonts::new();
        let mut doc = fixture();
        let node = crate::facet::sample_node("ordinary", "rectangle");
        doc.pages[0].children.push(node.id.clone());
        doc.nodes.insert(node.id.clone(), node);
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let bytes = components::byte_measurements();
        let full = crate::editing::document_size_count_calls();
        for x in [1., -0., 23.125, 1e-9] {
            let before = state.document.as_ref().unwrap();
            let mut changed = before.nodes["ordinary"].clone();
            changed.transform.0[4] = x;
            let patch = DocumentPatch {
                nodes: BTreeMap::from([("ordinary".into(), Some(changed))]),
                fields: BTreeMap::new(),
            };
            let result: serde_json::Value = serde_json::from_str(
                &state
                    .patch(
                        &serde_json::to_string(&patch).unwrap(),
                        state.receipt,
                        &fonts,
                    )
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(result["stats"]["instanceRoots"], 0);
            assert_eq!(result["stats"]["scoped"], true);
            assert_eq!(
                state.ledger.as_ref().unwrap().bytes(),
                serde_json::to_vec(state.document.as_ref().unwrap())
                    .unwrap()
                    .len()
            );
        }
        assert_eq!(components::byte_measurements(), bytes);
        assert_eq!(crate::editing::document_size_count_calls(), full);
        let saved = state.document.clone();
        let receipt = state.receipt;
        let size = state.ledger.as_ref().unwrap().bytes();
        let mut invalid = state.document.as_ref().unwrap().nodes["ordinary"].clone();
        invalid.opacity = 2.;
        let patch = DocumentPatch {
            nodes: BTreeMap::from([("ordinary".into(), Some(invalid))]),
            fields: BTreeMap::new(),
        };
        assert!(
            state
                .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
                .is_err()
        );
        assert_eq!(state.document, saved);
        assert_eq!(state.receipt, receipt);
        assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
    }
    #[test]
    fn ordinary_reparent_resolves_both_islands_and_rejects_partial_or_cyclic_topology_atomically() {
        let fonts = Fonts::new();
        let mut doc = fixture();
        for (id, children) in [("left", vec!["moving".to_owned()]), ("right", vec![])] {
            let mut n = crate::facet::sample_node(id, "frame");
            n.children = children;
            doc.pages[0].children.push(id.into());
            doc.nodes.insert(id.into(), n);
        }
        doc.nodes.insert(
            "moving".into(),
            crate::facet::sample_node("moving", "rectangle"),
        );
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let before = state.document.as_ref().unwrap().clone();
        let mut candidate = before.clone();
        candidate.nodes.get_mut("left").unwrap().children.clear();
        candidate
            .nodes
            .get_mut("right")
            .unwrap()
            .children
            .push("moving".into());
        candidate.nodes.get_mut("moving").unwrap().transform.0[4] = 23.125;
        let patch = DocumentPatch::between(&before, &candidate).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], true);
        assert_eq!(reply["stats"]["instanceRoots"], 0);
        assert_eq!(reply["stats"]["layoutRoots"], 2);
        resolve_full(&mut candidate, &fonts).unwrap();
        assert_eq!(state.document.as_ref(), Some(&candidate));
        assert_eq!(
            state.ledger.as_ref().unwrap().bytes(),
            serde_json::to_vec(&candidate).unwrap().len()
        );
        let receipt = state.receipt;
        let size = state.ledger.as_ref().unwrap().bytes();
        for children in [vec!["moving".into()], vec!["left".into()]] {
            let mut n = state.document.as_ref().unwrap().nodes["left"].clone();
            n.children = children;
            let bad = DocumentPatch {
                nodes: BTreeMap::from([("left".into(), Some(n))]),
                fields: BTreeMap::new(),
            };
            assert!(
                state
                    .patch(&serde_json::to_string(&bad).unwrap(), receipt, &fonts)
                    .is_err()
            );
            assert_eq!(state.document.as_ref(), Some(&candidate));
            assert_eq!(state.receipt, receipt);
            assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
        }
    }
    #[test]
    fn scoped_validation_still_rejects_changed_node_bodies_and_invalid_derived_descendants() {
        let fonts = Fonts::new();
        let mut doc = fixture();
        let mut parent = crate::facet::sample_node("ordinary", "frame");
        parent.width = 1.;
        parent.children = vec!["sized".into()];
        let mut child = crate::facet::sample_node("sized", "rectangle");
        child.width = 20.;
        child.transform.0[4] = 2.;
        child.constraints=Some(serde_json::from_value(json!({"horizontal":"scale","vertical":"start","referenceWidth":1,"referenceHeight":parent.height})).unwrap());
        doc.pages[0].children.push(parent.id.clone());
        doc.nodes.insert(parent.id.clone(), parent);
        doc.nodes.insert(child.id.clone(), child);
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let before = state.document.clone().unwrap();
        let receipt = state.receipt;
        let bytes = state.ledger.as_ref().unwrap().bytes();
        for kind in 0..4 {
            let id = if kind == 3 { "ordinary" } else { "sized" };
            let mut next = before.nodes[id].clone();
            match kind {
                0 => next.opacity = 2.,
                1 => next.transform.0[4] = 1e12,
                2 => next.width = 0.,
                _ => next.width = 1e7,
            }
            let patch = DocumentPatch {
                nodes: BTreeMap::from([(id.into(), Some(next))]),
                fields: BTreeMap::new(),
            };
            assert!(plan_patch(&before, &patch).unwrap().is_some());
            assert!(
                state
                    .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
                    .is_err(),
                "case {kind}"
            );
            assert_eq!(state.document.as_ref(), Some(&before));
            assert_eq!(state.receipt, receipt);
            assert_eq!(state.ledger.as_ref().unwrap().bytes(), bytes);
        }
    }
    #[test]
    fn connector_on_another_page_does_not_force_a_full_plan() {
        let mut doc = fixture();
        let plain = crate::facet::sample_node("plain", "rectangle");
        doc.pages[0].children.push(plain.id.clone());
        doc.nodes.insert(plain.id.clone(), plain.clone());
        let cold = crate::facet::sample_node("cold", "rectangle");
        let mut wire = crate::facet::sample_node("wire", "vector");
        wire.connector=Some(serde_json::from_value(json!({"from":{"point":{"x":0.0,"y":0.0},"nodeId":"cold"},"to":{"point":{"x":10.0,"y":0.0},"nodeId":"cold"},"style":"straight"})).unwrap());
        doc.nodes.insert(cold.id.clone(), cold);
        doc.nodes.insert(wire.id.clone(), wire);
        doc.pages.push(crate::scene::Page {
            guides: Vec::new(),
            id: "p2".into(),
            name: "assets".into(),
            children: vec!["cold".into(), "wire".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        let mut changed = plain;
        changed.transform.0[4] = 12.;
        let patch = DocumentPatch {
            nodes: BTreeMap::from([("plain".into(), Some(changed))]),
            fields: BTreeMap::new(),
        };
        assert!(plan_patch(&doc, &patch).unwrap().is_some());
        let mut aimed = doc.nodes["wire"].clone();
        aimed.connector.as_mut().unwrap().to.node_id = Some("plain".into());
        doc.nodes.insert("wire".into(), aimed);
        assert!(plan_patch(&doc, &patch).unwrap().is_none());
    }
    #[test]
    fn cleared_ancestor_modes_rebuild_resolved_instance_geometry() {
        let fonts = Fonts::new();
        let source:Document=serde_json::from_value(json!({"schemaVersion":6,"id":"d","name":"ancestor modes",
   "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["main","dark"]}],
   "designSystem":{"collections":{"theme":{"name":"Theme","modes":["light","dark"],"defaultMode":"light"}},
    "variables":{"width":{"name":"Width","collection":"theme","kind":"number","values":{"light":20,"dark":80}}}},
   "nodes":{
    "main":{"id":"main","kind":"frame","width":100,"height":100,"children":["leaf"],"component":{}},
    "leaf":{"id":"leaf","kind":"rectangle","width":10,"height":10,"bindings":{"width":"width"}},
    "dark":{"id":"dark","kind":"frame","width":100,"height":100,"children":["b"],"variableModes":{"theme":"dark"}},
    "b":{"id":"b","kind":"frame","width":100,"height":100,"instance":{"componentId":"main"}}}})).unwrap();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&source).unwrap(), &fonts)
            .unwrap();
        let before = state.document.clone().unwrap();
        let placed = |doc: &Document| {
            doc.nodes
                .values()
                .find(|n| {
                    n.instance_origin
                        .as_ref()
                        .is_some_and(|o| o.owner == "b" && o.key == "leaf")
                })
                .unwrap()
                .width
        };
        assert_eq!(placed(&before), 80.);
        let mut next = before.clone();
        next.nodes.get_mut("dark").unwrap().variable_modes.clear();
        let patch = DocumentPatch::between(&before, &next).unwrap();
        assert!(plan_patch(&before, &patch).unwrap().is_none());
        let receipt = state.receipt;
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(&serde_json::to_string(&patch).unwrap(), receipt, &fonts)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], false);
        assert_eq!(placed(state.document.as_ref().unwrap()), 20.);
        resolve_full(&mut next, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &next);
    }
    fn generated(doc: &Document, owner: &str, key: &str) -> String {
        doc.nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == owner && o.key == key)
            })
            .unwrap()
            .id
            .clone()
    }
    fn nested_fixture() -> Document {
        serde_json::from_value(json!({"schemaVersion":21,"id":"nested","name":"nested",
   "pages":[{"id":"p","name":"p","background":"#ffffff","children":["badge","icon","button-set","card","card-instance","solo","solo-instance"]}],
   "nodes":{
    "mark":{"id":"mark","kind":"rectangle","width":8,"height":8,"fills":[{"kind":"solid","color":"#336699"}]},
    "badge":{"id":"badge","kind":"frame","width":16,"height":12,"children":["mark"],"component":{"variants":{},"properties":{}}},
    "badge-slot":{"id":"badge-slot","kind":"frame","width":16,"height":12,"componentKey":"badgeSlot","instance":{"componentId":"badge","overrides":{},"propertyValues":{}}},
    "swatch":{"id":"swatch","kind":"rectangle","width":10,"height":10,"transform":[1,0,0,1,12,0],"fills":[{"kind":"solid","color":"#336699"}]},
    "icon":{"id":"icon","kind":"frame","width":28,"height":16,"children":["badge-slot","swatch"],"component":{"variants":{},"properties":{}}},
    "icon-slot":{"id":"icon-slot","kind":"frame","width":28,"height":16,"componentKey":"iconSlot","instance":{"componentId":"icon","overrides":{},"propertyValues":{}}},
    "button-default":{"id":"button-default","kind":"frame","width":80,"height":24,"children":["icon-slot"],"component":{"variants":{"状态":"默认"},"properties":{}}},
    "button-hover-icon":{"id":"button-hover-icon","kind":"frame","width":28,"height":16,"componentKey":"iconSlot","instance":{"componentId":"icon","overrides":{},"propertyValues":{}}},
    "button-hover":{"id":"button-hover","kind":"frame","width":80,"height":24,"children":["button-hover-icon"],"component":{"variants":{"状态":"悬停"},"properties":{}}},
    "button-set":{"id":"button-set","kind":"section","width":200,"height":40,"componentSet":true,"children":["button-default","button-hover"]},
    "action":{"id":"action","kind":"frame","width":80,"height":24,"componentKey":"action","instance":{"componentId":"button-default","overrides":{},"propertyValues":{}}},
    "card":{"id":"card","kind":"frame","width":120,"height":48,"children":["action"],"component":{"variants":{},"properties":{}}},
    "card-instance":{"id":"card-instance","kind":"frame","width":120,"height":48,"transform":[1,0,0,1,20,16],
     "instance":{"componentId":"card","overrides":{"action/iconSlot/swatch":{"fills":[{"kind":"solid","color":"#c4552a"}]}},"propertyValues":{}}},
    "solo-mark":{"id":"solo-mark","kind":"rectangle","width":12,"height":8,"fills":[{"kind":"solid","color":"#224466"}]},
    "solo":{"id":"solo","kind":"frame","width":20,"height":14,"children":["solo-mark"],"component":{"variants":{},"properties":{}}},
    "solo-instance":{"id":"solo-instance","kind":"frame","width":20,"height":14,"transform":[1,0,0,1,180,16],"instance":{"componentId":"solo","overrides":{},"propertyValues":{}}}
   }})).unwrap()
    }
    #[test]
    fn nested_instance_drag_skips_reexpansion_without_switching_variant() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&nested_fixture()).unwrap(), &fonts)
            .unwrap();
        let base = state.document.clone().unwrap();
        let moved = generated(&base, "card-instance", "action");
        assert!(
            base.nodes[&moved].instance.is_some() && base.nodes[&moved].instance_origin.is_some()
        );
        assert_eq!(
            base.nodes[&moved].instance.as_ref().unwrap().component_id,
            "button-default"
        );
        let painted = generated(&base, "card-instance", "action/iconSlot/swatch");
        assert_eq!(
            serde_json::to_value(&base.nodes[&painted].fills).unwrap()[0]["color"],
            "#c4552a"
        );
        let mut drag = base.clone();
        drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 9.5;
        let transform = serde_json::to_value(drag.nodes[&moved].transform).unwrap();
        drag.nodes
            .get_mut("card-instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("action".into())
            .or_default()
            .insert("transform".into(), transform);
        let fast = nested_drag::fast_derivation_count();
        let patch = DocumentPatch::between(&base, &drag).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            nested_drag::fast_derivation_count(),
            fast + 1,
            "nested translation must keep the materialized tree"
        );
        assert_eq!(reply["nodes"], json!({}));
        assert_eq!(reply["removed"], json!([]));
        let mut oracle = drag.clone();
        resolve_full(&mut oracle, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &oracle);
        assert_eq!(
            state.document.as_ref().unwrap().nodes[&moved]
                .instance
                .as_ref()
                .unwrap()
                .component_id,
            "button-default"
        );
        assert_eq!(
            serde_json::to_value(&state.document.as_ref().unwrap().nodes[&painted].fills).unwrap()
                [0]["color"],
            "#c4552a"
        );
        let mut swapped = state.document.clone().unwrap();
        swapped
            .nodes
            .get_mut("card-instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("action".into())
            .or_default()
            .insert("swapComponent".into(), json!("button-hover"));
        let fast = nested_drag::fast_derivation_count();
        let patch = DocumentPatch::between(state.document.as_ref().unwrap(), &swapped).unwrap();
        state
            .patch(
                &serde_json::to_string(&patch).unwrap(),
                state.receipt,
                &fonts,
            )
            .unwrap();
        assert_eq!(
            nested_drag::fast_derivation_count(),
            fast,
            "variant switching stays on the full resolver"
        );
        let moved = generated(state.document.as_ref().unwrap(), "card-instance", "action");
        assert_eq!(
            state.document.as_ref().unwrap().nodes[&moved]
                .instance
                .as_ref()
                .unwrap()
                .component_id,
            "button-hover"
        );
        let mut oracle = swapped;
        resolve_full(&mut oracle, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &oracle);
    }
    #[test]
    fn top_level_instance_layout_and_images_do_not_use_nested_translation() {
        let fonts = Fonts::new();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&nested_fixture()).unwrap(), &fonts)
            .unwrap();
        let base = state.document.clone().unwrap();
        let mut top = base.clone();
        top.nodes.get_mut("solo-instance").unwrap().transform.0[4] += 6.;
        assert!(
            nested_drag::translation(&base, &DocumentPatch::between(&base, &top).unwrap())
                .is_none()
        );
        let moved = generated(&base, "card-instance", "action");
        let mut flowed = base.clone();
        flowed.nodes.get_mut("card-instance").unwrap().layout =
            Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap());
        flowed.nodes.get_mut(&moved).unwrap().transform.0[4] += 4.;
        let transform = serde_json::to_value(flowed.nodes[&moved].transform).unwrap();
        flowed
            .nodes
            .get_mut("card-instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("action".into())
            .or_default()
            .insert("transform".into(), transform);
        assert!(
            nested_drag::translation(&base, &DocumentPatch::between(&base, &flowed).unwrap())
                .is_none()
        );
        let mut laid = base.clone();
        laid.nodes.get_mut("card-instance").unwrap().layout =
            Some(serde_json::from_value(json!({"mode":"horizontal"})).unwrap());
        let mut laid_drag = laid.clone();
        laid_drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 4.;
        let transform = serde_json::to_value(laid_drag.nodes[&moved].transform).unwrap();
        laid_drag
            .nodes
            .get_mut("card-instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("action".into())
            .or_default()
            .insert("transform".into(), transform);
        assert!(
            nested_drag::translation(&laid, &DocumentPatch::between(&laid, &laid_drag).unwrap())
                .is_none()
        );
        let mut imaged = base.clone();
        imaged.nodes.get_mut(&moved).unwrap().fills.push(
            serde_json::from_value(
                json!({"kind":"image","color":"#ffffff","image":"mem://nested"}),
            )
            .unwrap(),
        );
        let mut drag = imaged.clone();
        drag.nodes.get_mut(&moved).unwrap().transform.0[4] += 3.;
        let transform = serde_json::to_value(drag.nodes[&moved].transform).unwrap();
        drag.nodes
            .get_mut("card-instance")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .entry("action".into())
            .or_default()
            .insert("transform".into(), transform);
        assert!(
            nested_drag::translation(&imaged, &DocumentPatch::between(&imaged, &drag).unwrap())
                .is_none()
        );
    }
    #[test]
    fn page_reparent_and_styled_transform_stay_scoped_and_roll_back_atomically() {
        let fonts = Fonts::new();
        let doc:Document=serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"page reparent",
   "pages":[{"id":"p","name":"p","background":"#ffffff","children":["comp","inst","frame"]}],
   "designSystem":{"styles":{"fill-brand":{"name":"Brand","kind":"paint","value":[{"kind":"solid","color":"#225588"}]}}},
   "nodes":{
    "comp":{"id":"comp","kind":"frame","width":40,"height":40,"component":{},"children":["c-leaf"]},
    "c-leaf":{"id":"c-leaf","kind":"rectangle","width":20,"height":20,"fills":[{"kind":"solid","color":"#112233"}]},
    "inst":{"id":"inst","kind":"frame","width":40,"height":40,"instance":{"componentId":"comp"}},
    "frame":{"id":"frame","kind":"frame","width":200,"height":200,"children":["card"]},
    "card":{"id":"card","kind":"rectangle","width":60,"height":40,"styleRefs":{"fills":"fill-brand"},"fills":[{"kind":"solid","color":"#225588"}]}
   }})).unwrap();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        let bytes_before = components::byte_measurements();
        // 1. Reparent styled card from frame out onto page root: must stay scoped!
        let before = state.document.clone().unwrap();
        let mut to_page = before.clone();
        to_page.nodes.get_mut("frame").unwrap().children.clear();
        to_page.pages[0].children.push("card".into());
        to_page.nodes.get_mut("card").unwrap().transform.0[4] = 310.;
        let patch = DocumentPatch::between(&before, &to_page).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], true);
        assert_eq!(reply["stats"]["instanceRoots"], 0);
        assert_eq!(
            components::byte_measurements(),
            bytes_before,
            "page reparent must not re-encode cold component document"
        );
        let mut oracle = to_page.clone();
        resolve_full(&mut oracle, &fonts).unwrap();
        assert_eq!(state.document.as_ref(), Some(&oracle));
        assert_eq!(
            state.ledger.as_ref().unwrap().bytes(),
            serde_json::to_vec(&oracle).unwrap().len()
        );
        // 2. Reparent styled card back from page into frame: must stay scoped!
        let mut to_frame = oracle.clone();
        to_frame.pages[0].children.retain(|id| id != "card");
        to_frame
            .nodes
            .get_mut("frame")
            .unwrap()
            .children
            .push("card".into());
        to_frame.nodes.get_mut("card").unwrap().transform.0[4] = 12.5;
        let patch = DocumentPatch::between(&oracle, &to_frame).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], true);
        let mut oracle2 = to_frame.clone();
        resolve_full(&mut oracle2, &fonts).unwrap();
        assert_eq!(state.document.as_ref(), Some(&oracle2));
        assert_eq!(
            state.ledger.as_ref().unwrap().bytes(),
            serde_json::to_vec(&oracle2).unwrap().len()
        );
        // 3. Invalid partial page reparent (duplicate child on both page and frame) rolls back pages and nodes atomically!
        let saved = state.document.clone();
        let receipt = state.receipt;
        let size = state.ledger.as_ref().unwrap().bytes();
        let mut invalid = oracle2.clone();
        invalid.pages[0].children.push("card".into());
        let bad = DocumentPatch::between(&oracle2, &invalid).unwrap();
        assert!(
            state
                .patch(&serde_json::to_string(&bad).unwrap(), receipt, &fonts)
                .is_err()
        );
        assert_eq!(state.document, saved);
        assert_eq!(state.receipt, receipt);
        assert_eq!(state.ledger.as_ref().unwrap().bytes(), size);
        // 4. Editing a styled property on `card` (not transform/children-only) still uses full resolution!
        let mut restyled = oracle2.clone();
        restyled.nodes.get_mut("card").unwrap().fills[0].color = "#ff0000".into();
        let patch = DocumentPatch::between(&oracle2, &restyled).unwrap();
        assert!(plan_patch(&oracle2, &patch).unwrap().is_none());
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], false);
        let mut oracle3 = restyled.clone();
        resolve_full(&mut oracle3, &fonts).unwrap();
        assert_eq!(state.document.as_ref(), Some(&oracle3));
        assert_eq!(
            state.document.as_ref().unwrap().nodes["card"].fills[0].color,
            "#225588"
        );
    }
    #[test]
    fn static_ancestor_style_ref_and_binding_stay_scoped_and_match_full() {
        let fonts = Fonts::new();
        let doc: Document = serde_json::from_value(json!({
   "schemaVersion": 26,
   "id": "d",
   "name": "static-ancestor-refs",
   "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["master", "panel"]}],
   "designSystem": {
    "styles": {
     "s-fill": {"name": "Fill", "kind": "paint", "value": [{"kind": "solid", "color": "#112233"}]}
    },
    "collections": {"c1": {"name": "Theme", "modes": ["light"], "defaultMode": "light"}},
    "variables": {"v-bg": {"name": "bg", "collection": "c1", "kind": "color", "values": {"light": "#eeeeee"}}},
    "activeModes": {"c1": "light"}
   },
   "nodes": {
    "master": {"id": "master", "kind": "frame", "width": 40, "height": 40, "component": {}, "children": ["compound"]},
    "compound": {"id": "compound", "kind": "vector", "width": 20, "height": 20, "booleanOperation": "compoundEvenodd", "styleRefs": {"fills": "s-fill"}, "children": ["leaf"]},
    "leaf": {"id": "leaf", "kind": "rectangle", "width": 16, "height": 16},
    "panel": {"id": "panel", "kind": "frame", "width": 200, "height": 200, "fills": [{"kind": "solid", "color": "#ffffff"}], "bindings": {"fills.0.color": "v-bg"}, "children": ["rect"]},
    "rect": {"id": "rect", "kind": "rectangle", "width": 50, "height": 50}
   }
  })).unwrap();
        let mut state = State::default();
        state
            .full(&serde_json::to_string(&doc).unwrap(), &fonts)
            .unwrap();
        // Rotate child inside compound boolean with styleRefs inside component master (0 instances)
        let base = state.document.clone().unwrap();
        let mut rot_leaf = base.clone();
        rot_leaf.nodes.get_mut("leaf").unwrap().transform =
            crate::math::Transform([0.8, 0.6, -0.6, 0.8, 2., 3.]);
        let patch = DocumentPatch::between(&base, &rot_leaf).unwrap();
        let reply: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply["stats"]["scoped"], true);
        assert_eq!(reply["stats"]["instanceRoots"], 0);
        let mut oracle = rot_leaf.clone();
        resolve_full(&mut oracle, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &oracle);
        // Rotate child inside frame with color binding
        let base2 = state.document.clone().unwrap();
        let mut rot_rect = base2.clone();
        rot_rect.nodes.get_mut("rect").unwrap().transform =
            crate::math::Transform([0.6, 0.8, -0.8, 0.6, 10., 12.]);
        let patch2 = DocumentPatch::between(&base2, &rot_rect).unwrap();
        let reply2: serde_json::Value = serde_json::from_str(
            &state
                .patch(
                    &serde_json::to_string(&patch2).unwrap(),
                    state.receipt,
                    &fonts,
                )
                .unwrap(),
        )
        .unwrap();
        assert_eq!(reply2["stats"]["scoped"], true);
        let mut oracle2 = rot_rect.clone();
        resolve_full(&mut oracle2, &fonts).unwrap();
        assert_eq!(state.document.as_ref().unwrap(), &oracle2);
    }
}
