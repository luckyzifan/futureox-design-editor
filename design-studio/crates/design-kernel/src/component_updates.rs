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
mod tests;
