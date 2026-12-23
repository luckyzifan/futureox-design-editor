use crate::scene::{Document, MaskChain, Node};
use foldhash::quality::RandomState as FoldRandomState;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Private derived topology only. Ordinals never leave this immutable index,
/// so a rebuilt revision cannot accidentally consume a recycled node handle.
pub(crate) struct Parents {
    ids: Vec<Arc<str>>,
    ordinals: HashMap<Arc<str>, u32, FoldRandomState>,
    parent: Box<[u32]>,
    child_index: Box<[u32]>,
    has_duplicate_parent: bool,
    has_dangling_child: bool,
}
const ROOT: u32 = u32::MAX;
impl Parents {
    pub(crate) fn empty() -> Self {
        Self {
            ids: Vec::new(),
            ordinals: HashMap::with_hasher(FoldRandomState::default()),
            parent: Box::new([]),
            child_index: Box::new([]),
            has_duplicate_parent: false,
            has_dangling_child: false,
        }
    }
    pub(crate) fn new(document: &Document) -> Self {
        let n = document.nodes.len();
        let mut ids: Vec<Arc<str>> = Vec::with_capacity(n);
        let mut ordinals: HashMap<Arc<str>, u32, FoldRandomState> =
            HashMap::with_capacity_and_hasher(n, FoldRandomState::default());
        for (index, id) in document.nodes.keys().enumerate() {
            let key: Arc<str> = Arc::from(id.as_str());
            ordinals.insert(key.clone(), index as u32);
            ids.push(key);
        }
        let mut parent = vec![ROOT; n].into_boxed_slice();
        let mut child_index = vec![0u32; n].into_boxed_slice();
        let mut has_duplicate_parent = false;
        let mut has_dangling_child = false;
        for (index, node) in document.nodes.values().enumerate() {
            for (c_idx, child) in node.children.iter().enumerate() {
                if let Some(&child_ord) = ordinals.get(child.as_str()) {
                    let c = child_ord as usize;
                    if parent[c] != ROOT {
                        has_duplicate_parent = true;
                    }
                    parent[c] = index as u32;
                    child_index[c] = c_idx as u32;
                } else {
                    has_dangling_child = true;
                }
            }
        }
        Self {
            ids,
            ordinals,
            parent,
            child_index,
            has_duplicate_parent,
            has_dangling_child,
        }
    }
    pub(crate) fn has_duplicate_parent(&self) -> bool {
        self.has_duplicate_parent
    }
    pub(crate) fn has_dangling_child(&self) -> bool {
        self.has_dangling_child
    }
    pub(crate) fn parent_of(&self, id: &str) -> Option<&str> {
        let ord = *self.ordinals.get(id)? as usize;
        let p = self.parent[ord];
        (p != ROOT).then(|| self.ids[p as usize].as_ref())
    }
    pub(crate) fn parent_with_index(&self, id: &str) -> Option<(&str, usize)> {
        let ord = *self.ordinals.get(id)? as usize;
        let p = self.parent[ord];
        (p != ROOT).then(|| {
            (
                self.ids[p as usize].as_ref(),
                self.child_index[ord] as usize,
            )
        })
    }
    pub(crate) fn ancestors(&self, id: &str) -> Ancestors<'_> {
        Ancestors {
            index: self,
            next: self
                .ordinals
                .get(id)
                .map_or(ROOT, |&i| self.parent[i as usize]),
        }
    }
}
pub(crate) struct Ancestors<'a> {
    index: &'a Parents,
    next: u32,
}
impl<'a> Iterator for Ancestors<'a> {
    type Item = &'a str;
    fn next(&mut self) -> Option<Self::Item> {
        if self.next == ROOT {
            return None;
        }
        let at = self.next as usize;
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

struct EffectScan<'a> {
    any_visible: bool,
    has_noise: bool,
    backdrop: Option<(&'a str, bool, bool)>,
}

/// Visit each effect once while delegating backdrop selection to the canonical
/// helper, so inert leading filters and glass keep their exact precedence.
fn scan_effects(node: &Node) -> EffectScan<'_> {
    let mut scan = EffectScan {
        any_visible: false,
        has_noise: false,
        backdrop: None,
    };
    for effect in &node.effects {
        if effect.visible {
            scan.any_visible = true;
            if effect.kind == "noise" {
                scan.has_noise = true;
            }
        }
        if scan.backdrop.is_none()
            && let Some(selected) = crate::scene::selected_backdrop(std::slice::from_ref(effect))
        {
            scan.backdrop = Some((
                selected.kind.as_str(),
                selected.sketch_backdrop,
                selected.sketch_ramp().is_some(),
            ));
        }
    }
    scan
}

struct EffectState<'a> {
    any_visible: bool,
    has_noise: bool,
    backdrop: Option<(&'a str, bool, bool)>,
    passes_backdrop: bool,
    blend_normal: bool,
    tint_absent: bool,
}

fn effect_state(node: &Node) -> EffectState<'_> {
    let effects = scan_effects(node);
    let tint_absent = node.tint_paint().is_none();
    EffectState {
        any_visible: effects.any_visible,
        has_noise: effects.has_noise,
        backdrop: effects.backdrop,
        passes_backdrop: node.blend == "pass-through" && !effects.any_visible && tint_absent,
        blend_normal: node.blend == "normal",
        tint_absent,
    }
}

/// Authored topology for a validated document. Proven property-only patches
/// retain these edges; structural changes and unproven installs replace them.
pub(crate) struct RenderIndex {
    pub(crate) parents: Parents,
    pub(crate) has_connectors: bool,
    pub(crate) sketch_mask_owners: HashSet<String>,
    pub(crate) has_instance_slots: bool,
    pub(crate) has_repeats: bool,
    pub(crate) has_spatial: bool,
    pub(crate) has_vector_brush: bool,
    pub(crate) has_mask_chain: bool,
    pub(crate) has_noise: bool,
    pub(crate) has_glass_backdrop: bool,
    pub(crate) background_blurs: Vec<String>,
    pub(crate) page_of_root: HashMap<String, String, FoldRandomState>,
    pub(crate) simple_page_tree: bool,
    pub(crate) page_roots: HashSet<String, FoldRandomState>,
}
const MASK_STARTS: u8 = 1;
const MASK_ACTIVE: u8 = 2;
const MASK_BREAK: u8 = 4;

impl RenderIndex {
    pub(crate) fn in_sketch_mask_chain(&self, id: &str) -> bool {
        !self.sketch_mask_owners.is_empty()
            && (self.sketch_mask_owners.contains(id)
                || self
                    .parents
                    .ancestors(id)
                    .any(|p| self.sketch_mask_owners.contains(p)))
    }
    fn effects_preserved(old: &Node, next: &Node) -> bool {
        let old = effect_state(old);
        let next = effect_state(next);
        old.has_noise == next.has_noise
            && old.backdrop == next.backdrop
            && old.passes_backdrop == next.passes_backdrop
            && old.blend_normal == next.blend_normal
            && old.any_visible == next.any_visible
            && old.tint_absent == next.tint_absent
    }
    pub(crate) fn same_child_set(a: &[String], b: &[String]) -> bool {
        if a == b {
            return true;
        }
        if a.len() != b.len() {
            return false;
        }
        let set: HashSet<&str> = a.iter().map(String::as_str).collect();
        set.len() == a.len() && b.iter().all(|id| set.contains(id.as_str()))
    }
    pub(crate) fn preserved_by(document: &Document, patch: &crate::editing::DocumentPatch) -> bool {
        let pages_preserved = match patch.fields.get("pages") {
            None => true,
            Some(value) => Vec::<crate::scene::Page>::deserialize(value).is_ok_and(|next_pages| {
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
                            && crate::sketch_masks::active(old) == crate::sketch_masks::active(next)
                            && crate::sketch_fade::active(old) == crate::sketch_fade::active(next)
                            && old.boolean_operation.is_some() == next.boolean_operation.is_some()
                            && old.repeat.is_some() == next.repeat.is_some()
                            && old.spatial.is_some() == next.spatial.is_some()
                            && old.vector_brush.is_some() == next.vector_brush.is_some()
                            && old.mask_chain == next.mask_chain
                            && Self::effects_preserved(old, next)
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
        let n = document.nodes.len();
        let mut ids: Vec<Arc<str>> = Vec::with_capacity(n);
        let mut ordinals: HashMap<Arc<str>, u32, FoldRandomState> =
            HashMap::with_capacity_and_hasher(n, FoldRandomState::default());
        let mut mask_flags: Vec<u8> = Vec::with_capacity(n);
        let mut has_any_mask = false;
        let mut has_noise = false;
        let mut has_glass_backdrop = false;
        let mut has_connectors = false;
        let mut has_instance_slots = false;
        let mut has_repeats = false;
        let mut has_spatial = false;
        let mut has_vector_brush = false;
        let mut has_mask_chain = false;
        let mut background_blurs = Vec::new();
        let mut sketch_mask_owners = HashSet::new();

        // Pass 1: build dense ordinals and gather all per-node feature flags in one scan.
        for (index, (id, node)) in document.nodes.iter().enumerate() {
            let key: Arc<str> = Arc::from(id.as_str());
            ordinals.insert(key.clone(), index as u32);
            ids.push(key);

            let mut mflags = 0u8;
            if node.mask {
                has_any_mask = true;
                if crate::sketch_masks::starts(node) {
                    mflags |= MASK_STARTS;
                }
                if crate::sketch_masks::active(node) {
                    mflags |= MASK_ACTIVE;
                }
            }
            if node.mask_chain == Some(MaskChain::Break) {
                mflags |= MASK_BREAK;
            }
            mask_flags.push(mflags);

            if crate::sketch_fade::active(node) {
                sketch_mask_owners.insert(node.id.clone());
            }
            if node.connector.is_some() {
                has_connectors = true;
            }
            if node
                .instance
                .as_ref()
                .is_some_and(|i| !i.slot_contents.is_empty())
            {
                has_instance_slots = true;
            }
            if node.repeat.is_some() {
                has_repeats = true;
            }
            if node.spatial.is_some() {
                has_spatial = true;
            }
            if node.vector_brush.is_some() {
                has_vector_brush = true;
            }
            if node.mask_chain.is_some() {
                has_mask_chain = true;
            }
            let effects = scan_effects(node);
            if effects.has_noise {
                has_noise = true;
            }
            if let Some((kind, _, _)) = effects.backdrop {
                if kind == "background-blur" {
                    background_blurs.push(id.clone());
                } else {
                    has_glass_backdrop = true;
                }
            }
        }

        // Pass 2: build parent/child_index columns and evaluate sketch mask interval owners
        // using the already-resolved child ordinals (avoiding BTreeMap lookups per child).
        let mut parent = vec![ROOT; n].into_boxed_slice();
        let mut child_index = vec![0u32; n].into_boxed_slice();
        let mut has_duplicate_parent = false;
        let mut has_dangling_child = false;
        for (index, node) in document.nodes.values().enumerate() {
            if node.children.is_empty() {
                continue;
            }
            let check_masks = has_any_mask && node.boolean_operation.is_none();
            let mut first_active = false;
            let mut needs_intervals = false;
            for (c_idx, child) in node.children.iter().enumerate() {
                if let Some(&child_ord) = ordinals.get(child.as_str()) {
                    let c = child_ord as usize;
                    if parent[c] != ROOT {
                        has_duplicate_parent = true;
                    }
                    parent[c] = index as u32;
                    child_index[c] = c_idx as u32;
                    if check_masks && !needs_intervals {
                        let flags = mask_flags[c];
                        if flags & MASK_STARTS != 0 {
                            needs_intervals = true;
                        } else if flags & MASK_ACTIVE != 0 {
                            if c_idx > 0 {
                                needs_intervals = true;
                            } else {
                                first_active = true;
                            }
                        } else if first_active && c_idx > 0 && (flags & MASK_BREAK != 0) {
                            needs_intervals = true;
                        }
                    }
                } else {
                    has_dangling_child = true;
                }
            }
            if needs_intervals {
                sketch_mask_owners.insert(node.id.clone());
            }
        }

        let total_page_children: usize = document.pages.iter().map(|p| p.children.len()).sum();
        let mut page_of_root =
            HashMap::with_capacity_and_hasher(total_page_children, FoldRandomState::default());
        let mut page_roots =
            HashSet::with_capacity_and_hasher(total_page_children, FoldRandomState::default());
        let mut simple_page_tree = true;
        for page in &document.pages {
            if ordinals.contains_key(page.id.as_str()) {
                simple_page_tree = false;
            }
            let mut page_needs_intervals = false;
            for child in &page.children {
                if let Some(&ord) = ordinals.get(child.as_str()) {
                    let o = ord as usize;
                    if parent[o] != ROOT {
                        simple_page_tree = false;
                    }
                    if has_any_mask && (mask_flags[o] & (MASK_STARTS | MASK_ACTIVE) != 0) {
                        page_needs_intervals = true;
                    }
                }
                if page_of_root
                    .insert(child.clone(), page.id.clone())
                    .is_some()
                {
                    simple_page_tree = false;
                }
                page_roots.insert(child.clone());
            }
            if page_needs_intervals {
                sketch_mask_owners.extend(page.children.iter().cloned());
            }
        }

        let parents = Parents {
            ids,
            ordinals,
            parent,
            child_index,
            has_duplicate_parent,
            has_dangling_child,
        };
        Self {
            parents,
            has_connectors,
            sketch_mask_owners,
            has_instance_slots,
            has_repeats,
            has_spatial,
            has_vector_brush,
            has_mask_chain,
            has_noise,
            has_glass_backdrop,
            background_blurs,
            page_of_root,
            simple_page_tree,
            page_roots,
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

    #[test]
    fn fused_render_index_matches_individual_scans_and_duplicate_parent_detection() {
        let doc: Document = serde_json::from_value(json!({
   "schemaVersion": 23,
   "id": "d-fused",
   "name": "fused",
   "pages": [
    {"id": "p1", "name": "P1", "background": "#ffffff", "children": ["grp", "pmask"]},
    {"id": "p2", "name": "P2", "background": "#ffffff", "children": ["r2"]}
   ],
   "nodes": {
    "grp": {"id": "grp", "kind": "frame", "width": 200, "height": 200, "children": ["m1", "c1", "brk", "blur"]},
    "m1": {"id": "m1", "kind": "rectangle", "width": 50, "height": 50, "mask": true, "maskChain": "start"},
    "c1": {"id": "c1", "kind": "rectangle", "width": 50, "height": 50, "effects": [{"kind": "noise", "radius": 1, "visible": true, "color": "#000000"}]},
    "brk": {"id": "brk", "kind": "rectangle", "width": 10, "height": 10, "maskChain": "break"},
    "blur": {"id": "blur", "kind": "rectangle", "width": 30, "height": 30, "effects": [{"kind": "background-blur", "radius": 8, "visible": true, "color": "#000000"}]},
    "pmask": {"id": "pmask", "kind": "rectangle", "width": 40, "height": 40, "mask": true, "maskType": "shape"},
    "r2": {"id": "r2", "kind": "rectangle", "width": 40, "height": 40}
   }
  })).unwrap();
        let index = RenderIndex::new(&doc);
        assert_eq!(
            index.sketch_mask_owners,
            crate::sketch_masks::owners(&doc, &index.parents)
        );
        assert!(index.has_noise);
        assert!(index.has_mask_chain);
        assert!(!index.has_vector_brush);
        assert!(!index.has_connectors);
        assert!(!index.has_repeats);
        assert!(!index.has_spatial);
        assert_eq!(index.background_blurs, vec!["blur".to_string()]);
        assert_eq!(index.parents.parent_of("c1"), Some("grp"));
        assert_eq!(index.parents.parent_with_index("c1"), Some(("grp", 1)));
        assert_eq!(index.parents.parent_with_index("blur"), Some(("grp", 3)));
        assert_eq!(index.parents.parent_of("grp"), None);
        assert!(!index.parents.has_duplicate_parent());
        assert!(!index.parents.has_dangling_child());
        assert!(index.simple_page_tree);
        assert_eq!(index.page_of_root.get("r2").map(String::as_str), Some("p2"));

        // Changing maskChain invalidates preserved_by proof
        let mut altered = doc.clone();
        altered.nodes.get_mut("brk").unwrap().mask_chain = None;
        assert!(!RenderIndex::preserved_by(
            &doc,
            &crate::editing::DocumentPatch::between(&doc, &altered).unwrap()
        ));

        // Duplicate parent is detected in O(1) via Parents::has_duplicate_parent
        let mut dup = doc.clone();
        dup.nodes.get_mut("r2").unwrap().children.push("c1".into());
        let dup_idx = RenderIndex::new(&dup);
        assert!(dup_idx.parents.has_duplicate_parent());
    }

    fn node_with_effects(effects: serde_json::Value) -> Node {
        serde_json::from_value(json!({
            "id": "n", "kind": "rectangle", "width": 40., "height": 40.,
            "fills": [{"kind": "solid", "color": "#336699"}],
            "effects": effects
        }))
        .unwrap()
    }

    fn legacy_effects_preserved(old: &Node, next: &Node) -> bool {
        old.effects.iter().any(|e| e.visible && e.kind == "noise")
            == next.effects.iter().any(|e| e.visible && e.kind == "noise")
            && old.backdrop_effect().map(|e| {
                (
                    e.kind.as_str(),
                    e.sketch_backdrop,
                    e.sketch_ramp().is_some(),
                )
            }) == next.backdrop_effect().map(|e| {
                (
                    e.kind.as_str(),
                    e.sketch_backdrop,
                    e.sketch_ramp().is_some(),
                )
            })
            && old.passes_backdrop() == next.passes_backdrop()
            && (old.blend == "normal") == (next.blend == "normal")
            && old.effects.iter().any(|e| e.visible) == next.effects.iter().any(|e| e.visible)
            && old.tint_paint().is_none() == next.tint_paint().is_none()
    }

    #[test]
    fn effect_scan_matches_legacy_selection_and_visibility_flags() {
        let cases = [
            json!([]),
            json!([{"kind": "background-blur", "radius": 0, "visible": true,
                    "color": "#000000"}]),
            json!([{"kind": "background-blur", "radius": 0, "visible": true,
                    "color": "#000000"},
                   {"kind": "glass", "radius": 0, "amount": 2, "visible": true,
                    "sketchBackdrop": true, "color": "#000000",
                    "gradientBlur": {"start": [0., 0.], "end": [1., 0.],
                        "startCount": 1., "endCount": 1.,
                        "sketch": {"shape": "linear", "ellipse": 0.,
                            "stops": [{"offset": 0., "strength": 0.5},
                                      {"offset": 1., "strength": 1.}]}}}]),
            json!([{"kind": "noise", "radius": 1, "visible": true,
                    "color": "#000000"},
                   {"kind": "background-blur", "radius": 8, "visible": true,
                    "color": "#000000"},
                   {"kind": "glass", "radius": 8, "amount": 2, "visible": true,
                    "color": "#000000"}]),
            json!([{"kind": "glass", "radius": 8, "amount": 2, "visible": false,
                    "color": "#000000"}]),
        ];
        for effects in cases {
            let node = node_with_effects(effects);
            let scan = scan_effects(&node);
            assert_eq!(
                scan.backdrop,
                node.backdrop_effect().map(|e| (
                    e.kind.as_str(),
                    e.sketch_backdrop,
                    e.sketch_ramp().is_some()
                ))
            );
            assert_eq!(scan.any_visible, node.effects.iter().any(|e| e.visible));
            assert_eq!(
                scan.has_noise,
                node.effects.iter().any(|e| e.visible && e.kind == "noise")
            );
        }
    }

    #[test]
    fn preserved_by_effect_glass_and_tint_proofs_match_legacy_exactly() {
        let base = node_with_effects(json!([{
            "kind": "glass", "radius": 8, "amount": 2, "visible": true,
            "sketchBackdrop": true, "color": "#000000",
            "gradientBlur": {"start": [0., 0.], "end": [1., 0.],
                "startCount": 1., "endCount": 1.,
                "sketch": {"shape": "linear", "ellipse": 0.,
                    "stops": [{"offset": 0., "strength": 0.5},
                              {"offset": 1., "strength": 1.}]}}
        }]));
        let mut mutations = Vec::new();
        let mut m = base.clone();
        m.width = 44.;
        mutations.push(("resize", m, true));
        let mut m = base.clone();
        m.effects[0].kind = "background-blur".into();
        mutations.push(("glass to blur", m, false));
        let mut m = base.clone();
        m.effects[0].sketch_backdrop = false;
        mutations.push(("sketch backdrop flag", m, false));
        let mut m = base.clone();
        m.effects[0].gradient_blur.as_mut().unwrap().sketch = None;
        mutations.push(("sketch ramp removed", m, false));
        let mut m = base.clone();
        m.effects.push(
            serde_json::from_value(json!({
                "kind": "noise", "radius": 1, "visible": true, "color": "#000000"
            }))
            .unwrap(),
        );
        mutations.push(("visible noise added", m, false));
        let mut m = base.clone();
        m.effects.push(
            serde_json::from_value(json!({
                "kind": "noise", "radius": 1, "visible": false, "color": "#000000"
            }))
            .unwrap(),
        );
        mutations.push(("invisible noise added", m, true));
        let mut m = base.clone();
        m.effects[0].visible = false;
        mutations.push(("backdrop hidden", m, false));
        let mut m = base.clone();
        m.blend = "pass-through".into();
        mutations.push(("blend pass-through", m, false));
        let mut m = base.clone();
        m.fills
            .push(serde_json::from_value(json!({"kind": "solid", "color": "#ffffff"})).unwrap());
        mutations.push(("plain fill added", m, true));
        let mut m = base.clone();
        m.fills.push(
            serde_json::from_value(json!({
                "id": crate::interop::SKETCH_INSTANCE_TINT,
                "kind": "solid", "color": "#ffffff"
            }))
            .unwrap(),
        );
        mutations.push(("instance tint fill added", m, false));
        for (label, mutated, expected) in mutations {
            let legacy = legacy_effects_preserved(&base, &mutated);
            assert_eq!(legacy, expected, "{label}");
            assert_eq!(
                RenderIndex::effects_preserved(&base, &mutated),
                legacy,
                "{label}"
            );
            let doc: Document = serde_json::from_value(json!({
                "schemaVersion": 2, "id": "d", "name": "d",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n"]}],
                "nodes": {"n": {"id": "n", "kind": "rectangle", "width": 40., "height": 40.}}
            }))
            .unwrap();
            let mut before = doc.clone();
            before.nodes.insert("n".into(), base.clone());
            let mut after = doc;
            after.nodes.insert("n".into(), mutated);
            assert_eq!(
                RenderIndex::preserved_by(
                    &before,
                    &crate::editing::DocumentPatch::between(&before, &after).unwrap()
                ),
                expected,
                "{label}"
            );
        }
    }
}
