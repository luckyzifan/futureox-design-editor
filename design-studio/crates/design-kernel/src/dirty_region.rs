#![allow(clippy::cloned_ref_to_slice_refs)]
//! Dirty-region derivation over the op log.
//!
//! Editing currently re-renders the whole viewport per keystroke. This module
//! derives, from the ops applied between two document revisions, the
//! world-space bounds whose pixels can differ — then intersects that with the
//! tile grid used by the progressive canvas ([`crate::tile_stack`]) so callers
//! can repaint only the affected tiles.
//!
//! The contract is deliberately one-sided: over-reporting is allowed (extra
//! tiles are repainted needlessly), under-reporting is not (missing tiles show
//! stale pixels). Anything the derivation cannot bound — unknown op targets,
//! non-finite geometry, tile budgets exceeded — degrades to `full` instead of
//! guessing. All results are a pure function of the inputs; no clocks, no
//! iteration-order effects.
//!
//! Bounds are in *page/world space*: the same space [`crate::tile_stack::raster_addresses`]
//! expects, where `device = world * zoom + phase`.
use crate::font::Fonts;
use crate::math::Transform;
use crate::ops::Op;
use crate::path::{LocalPaths, SharedPaths};
use crate::scene::{Document, Node};
use crate::tile_stack::raster_addresses;
use std::collections::{BTreeMap, HashMap};

/// Tile addressing parameters; mirrors the arguments of
/// [`crate::tile_stack::raster_addresses`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TileGrid {
    /// World-to-device scale. Must match the zoom used to render.
    pub zoom: f64,
    /// Device-space phase of the tile origin in `[0, 1)`.
    pub phase: [f64; 2],
    /// Upper bound on emitted tile addresses before degrading to full.
    pub limit: usize,
}

impl TileGrid {
    pub fn new(zoom: f64, phase: [f64; 2], limit: usize) -> Self {
        TileGrid { zoom, phase, limit }
    }
}

/// Result of a dirty-region derivation.
#[derive(Clone, Debug, PartialEq)]
pub struct DirtyRegion {
    /// `true` when the derivation cannot bound the change; the caller must
    /// re-render everything. Never a guess: it is set for unknown targets,
    /// non-finite geometry, or exceeded tile budgets.
    pub full: bool,
    /// Why `full` was chosen, for diagnostics and honest reporting.
    pub reason: Option<&'static str>,
    /// Union [x, y, width, height] in page units, before viewport clipping.
    /// `None` iff `full`.
    pub world_bounds: Option<[f64; 4]>,
    /// Bounded disjoint-or-overlapping paint rectangles; union above is compatibility metadata.
    pub world_rects: Vec<[f64; 4]>,
    /// Tile addresses covering `world_bounds ∩ viewport`, sorted and unique.
    /// Empty when nothing visible changed.
    pub tiles: Vec<[i32; 2]>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct PatchDamage {
    /// Compiler policy/resources are unchanged; hosts may retain disjoint packets.
    #[serde(rename = "translationOnly", skip_serializing_if = "Option::is_none")]
    pub translation_only: Option<bool>,
    pub full: bool,
    /// Which conservative gate rejected the bounded proof; `Some` iff `full`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    /// World rectangle [x, y, width, height]. None with full=false means no paint change.
    pub bounds: Option<[f64; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rects: Option<Vec<[f64; 4]>>,
}

/// Dependencies a caller has already proved absent from every revision of a
/// patch. Each flag is a proof of absence: `false` means *unknown*, and an
/// unknown fact keeps the complete derivation. The proofs are read from the
/// documents themselves (see `of_document`), never from a derived cache, so
/// they cannot go stale.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DamageFacts {
    /// No node carries a connector, so nothing attaches to an edited subtree.
    pub(crate) no_connectors: bool,
    /// No node has a backdrop effect other than `background-blur`.
    pub(crate) no_glass: bool,
    /// No node has a `background-blur` backdrop effect, so no reader propagates.
    pub(crate) no_background_blurs: bool,
}

impl DamageFacts {
    pub(crate) const UNKNOWN: Self = Self {
        no_connectors: false,
        no_glass: false,
        no_background_blurs: false,
    };

    /// Narrow by one node a patch is about to install. Only ever a proof of
    /// absence is lost; a patch cannot create one.
    pub(crate) fn admitting(mut self, node: &Node) -> Self {
        self.no_connectors &= node.connector.is_none();
        match node.backdrop_effect() {
            None => {}
            Some(effect) if effect.kind == "background-blur" => self.no_background_blurs = false,
            Some(_) => self.no_glass = false,
        }
        self
    }

    /// `admitting` for every node the patch installs. Valid for the revision a
    /// patch produces from the scanned document: its other nodes are unchanged.
    pub(crate) fn admitting_patch(self, patch: &crate::editing::DocumentPatch) -> Self {
        patch.nodes.values().flatten().fold(self, Self::admitting)
    }

    /// The exact facts of one document, by the predicates the index uses.
    /// One allocation-free pass over the node table; it replaces a traversal
    /// of the page graph per gate, each with a node lookup per visit.
    pub(crate) fn of_document(document: &Document) -> Self {
        let mut facts = Self {
            no_connectors: true,
            no_glass: true,
            no_background_blurs: true,
        };
        for node in document.nodes.values() {
            facts = facts.admitting(node);
            if !facts.no_connectors && !facts.no_glass && !facts.no_background_blurs {
                return DamageFacts::UNKNOWN;
            }
        }
        facts
    }
}

#[derive(serde::Serialize)]
struct AnalyticBackdropRead {
    /// Conservative world-space write rectangle and Gaussian support.
    bounds: [f64; 4],
    reach: f64,
}

#[derive(serde::Serialize)]
pub(crate) struct AnalyticDisplayDamage {
    direct: [[f64; 4]; 2],
    reads: Vec<AnalyticBackdropRead>,
    #[serde(rename = "repairBlockers", skip_serializing_if = "Option::is_none")]
    repair_blockers: Option<Vec<[f64; 4]>>,
}

/// Collect finite stationary readers in painter order on the moved leaf's page.
/// Caller already proved a rigid patch of the resolved scene. Consumers use
/// these bounds only at the current native display sampling scale.
pub(crate) fn analytic_display_damage(
    doc: &Document,
    parents: &crate::render_index::Parents,
    moved: &str,
    transform: Transform,
    native_zoom: f64,
    fonts: &Fonts,
) -> Option<AnalyticDisplayDamage> {
    if doc.color_management.is_some() || !doc.animations.is_empty() {
        return None;
    }
    let selected = doc.nodes.get(moved)?;
    if selected.kind != "vector"
        || selected.mask
        || !selected.render_children().is_empty()
        || selected.effects.iter().any(|e| e.visible)
        || parents.ancestors(moved).any(|id| {
            doc.nodes.get(id).is_none_or(|node| {
                node.mask
                    || doc.mask_child(node).is_some()
                    || node.boolean_operation.is_some()
                    || node.effects.iter().any(|e| e.visible)
            })
        })
    {
        return None;
    }
    let outlined_stroke =
        outlined_stroke_translation_bounds(doc, parents, moved, transform, native_zoom);
    let mut repair_blockers = outlined_stroke.map(|_| Vec::new());
    let root = parents.ancestors(moved).last().unwrap_or(moved);
    let page = doc
        .pages
        .iter()
        .find(|page| page.children.iter().any(|id| id == root))?;
    let mut stack: Vec<_> = page
        .children
        .iter()
        .rev()
        .map(|id| (id.as_str(), Transform::default(), true))
        .collect();
    let mut reads = Vec::new();
    let mut painted_move = false;
    let mut visited = 0;
    while let Some((id, parent, pointwise)) = stack.pop() {
        visited += 1;
        if visited > 4096 {
            return None;
        }
        let node = doc.nodes.get(id)?;
        if !node.visible || node.opacity <= 0. {
            continue;
        }
        painted_move |= id == moved;
        let matrix = parent.concat(node.transform);
        let visible: Vec<_> = node
            .effects
            .iter()
            .filter(|effect| effect.visible)
            .collect();
        let local = visible
            .iter()
            .all(|effect| effect.kind == "background-blur");
        // A pass-through filter can consume the incoming painter even without
        // an explicit backdrop effect. It has no certificate in this lane.
        if node.passes_backdrop() && !local {
            return None;
        }
        if let Some(effect) = node.backdrop_effect() {
            let [a, b, c, d, _, _] = matrix.0;
            if !pointwise
                || !local
                || node.mask
                || node.passes_backdrop()
                || node.clip
                || node.kind == "text"
                || effect.glass.is_some()
                || visible.len() != 1
                || effect.kind != "background-blur"
                || !effect.sketch_backdrop
                || effect.gradient_blur.is_some()
                || b != 0.
                || c != 0.
                || a <= 0.
                || d <= 0.
            {
                return None;
            }
            let reach = 3. * effect.sketch_backdrop_sigma(matrix.max_scale());
            if !reach.is_finite() || !(0. ..=128.).contains(&reach) || reads.len() >= 12 {
                return None;
            }
            // Boolean paint is a resolved outline; render_children() omits
            // the operands. Bounds use the same fill path as the GPU.
            let paths = node.paths().ok()?;
            let b = crate::bounds::path_bounds(&paths.0, matrix)?;
            let bounds = [b.x - 2., b.y - 2., b.width + 4., b.height + 4.];
            if bounds
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1_000_000.)
            {
                return None;
            }
            // Backdrops capture the incoming painter before drawing their
            // own children. Anything painted before the moving leaf has the
            // same input in both revisions.
            if painted_move {
                reads.push(AnalyticBackdropRead { bounds, reach });
            }
            if let Some(blockers) = &mut repair_blockers {
                blockers.push(bounds);
            }
        }
        for child in node.render_children().iter().rev() {
            stack.push((
                child.as_str(),
                matrix,
                pointwise && local && !node.mask && node.boolean_operation.is_none(),
            ));
        }
    }
    if !painted_move {
        return None;
    }
    // The general damage envelope may interleave ancestor or reader bounds.
    // Issue the old and new resolved footprints directly for this certificate.
    let direct = outlined_stroke
        .or_else(|| resolved_translation_bounds(doc, parents, moved, transform, fonts))?
        .map(bounds_rect);
    Some(AnalyticDisplayDamage {
        direct,
        reads,
        repair_blockers,
    })
}

/// Compute the actual outlined ink with the same device-scale tolerance as
/// the analytic tile compiler. The authored miter limit is only a ceiling.
fn outlined_stroke_translation_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    next: Transform,
    native_zoom: f64,
) -> Option<[[f64; 4]; 2]> {
    let node = doc.nodes.get(id)?;
    let mut strokes = node
        .strokes
        .iter()
        .filter(|s| crate::individual_stroke::stroke_has_ink(node, s));
    let stroke = strokes.next()?;
    if strokes.next().is_some()
        || node.fills.iter().any(|p| p.visible)
        || node.blend != "normal"
        || node.clip
        || node.derived_path.is_some()
        || node.vector_brush.is_some()
        || node.dynamic_stroke.is_some()
        || node.path_offset != 0.
        || node
            .network
            .as_ref()
            .is_none_or(|network| crate::stroke::has_zero_seam_edge(network))
        || crate::individual_stroke::weights_for(node, stroke).is_some()
        || stroke.paint.kind != "solid"
        || stroke.align != "center"
        || !matches!(stroke.cap.as_str(), "butt" | "square")
        || !matches!(stroke.join.as_str(), "miter" | "bevel")
        || !stroke.dash.is_empty()
        || !stroke.width_profile.is_empty()
        || !stroke.start_marker.is_none()
        || !stroke.end_marker.is_none()
        || !(0. ..=128.).contains(&stroke.width)
    {
        return None;
    }
    let (_, path) = node.paths().ok()?;
    if path.commands.len() > 32 {
        return None;
    }
    let ancestors: Vec<_> = parents.ancestors(id).collect();
    let mut matrix = Transform::default();
    let mut device = Transform([native_zoom, 0., 0., native_zoom, 0., 0.]);
    for id in ancestors.iter().rev() {
        let transform = doc.nodes.get(*id)?.transform;
        matrix = matrix.concat(transform);
        device = device.concat(transform);
    }
    let scale = device.concat(node.transform).max_scale();
    if !(0.125..=64.).contains(&scale) {
        return None;
    }
    let tolerance = 0.125 / scale;
    let lines = path.flatten(Transform::default(), tolerance).ok()?;
    let outline = crate::stroke::expand(&lines, stroke, tolerance, 0.).ok()?;
    let bounds = |transform| {
        let m = matrix.concat(transform);
        let mut b = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for point in outline.iter().flat_map(|c| c.points.iter()) {
            let p = m.point(*point);
            if !p.finite() {
                return None;
            }
            union_box(&mut b, [p.x - 2., p.y - 2., p.x + 2., p.y + 2.]);
        }
        b.iter()
            .all(|v| v.is_finite() && v.abs() <= 1_000_000.)
            .then_some(b)
    };
    Some([bounds(node.transform)?, bounds(next)?])
}

/// Conservative production admission for skipping tile compilation. Complex
/// scenes retain their existing exact compilation-witness path. Logical boxes
/// are not a proof for text/path/connector/backdrop/layout dependencies.
/// Parent chain index for mask-chain checks: child id -> parent id.
fn parent_index(doc: &Document) -> BTreeMap<&str, &str> {
    parent_index_pages(doc, None)
}
fn parent_index_pages<'a>(
    doc: &'a Document,
    only: Option<&std::collections::BTreeSet<&'a str>>,
) -> BTreeMap<&'a str, &'a str> {
    let mut parents = BTreeMap::new();
    for page in &doc.pages {
        if only.is_some_and(|pages| !pages.contains(page.id.as_str())) {
            continue;
        }
        let mut stack: Vec<&String> = page.children.iter().collect();
        while let Some(id) = stack.pop() {
            if let Some(node) = doc.nodes.get(id) {
                note_indexed();
                for child in &node.children {
                    parents.insert(child.as_str(), id.as_str());
                }
                stack.extend(node.children.iter());
            }
        }
    }
    parents
}

struct DamageContext<'a> {
    document: &'a Document,
    pages: Option<std::collections::BTreeSet<&'a str>>,
    parents: BTreeMap<&'a str, &'a str>,
    with_pages: std::cell::OnceCell<BTreeMap<&'a str, &'a str>>,
}
impl<'a> DamageContext<'a> {
    fn new(document: &'a Document, pages: Option<&std::collections::BTreeSet<&'a str>>) -> Self {
        Self {
            document,
            pages: pages.cloned(),
            parents: parent_index_pages(document, pages),
            with_pages: std::cell::OnceCell::new(),
        }
    }
    fn including_pages(&self) -> &BTreeMap<&'a str, &'a str> {
        self.with_pages.get_or_init(|| {
            // The optical map includes page roots. The mask-chain map does
            // not. Preserve the original traversal for ambiguous raw graphs.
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
                return parent_map_pages(self.document, self.pages.as_ref());
            }
            #[cfg(test)]
            PARENT_MAP_CONSTRUCTIONS.with(|count| count.set(count.get() + 1));
            let mut parents = self.parents.clone();
            for page in self.document.pages.iter().filter(selected) {
                for id in &page.children {
                    parents.insert(id.as_str(), page.id.as_str());
                }
            }
            parents
        })
    }
}
/// Pages that own every edited id. None means an id is not under any page, so
/// the caller keeps the full index.
fn edited_pages<'a>(
    doc: &'a Document,
    ids: &[&str],
) -> Option<std::collections::BTreeSet<&'a str>> {
    let mut pending: std::collections::BTreeSet<&str> = ids
        .iter()
        .copied()
        .filter(|id| doc.nodes.contains_key(*id))
        .collect();
    let mut pages = std::collections::BTreeSet::new();
    if pending.is_empty() {
        return Some(pages);
    }
    for page in &doc.pages {
        if pending.is_empty() {
            break;
        }
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        let mut guard = 0usize;
        while let Some(id) = stack.pop() {
            guard += 1;
            if guard > doc.nodes.len() {
                return None;
            }
            if pending.remove(id) {
                pages.insert(page.id.as_str());
            }
            if let Some(node) = doc.nodes.get(id) {
                stack.extend(node.children.iter().map(String::as_str));
            }
        }
    }
    pending.is_empty().then_some(pages)
}
fn foreign_connector_targets(
    doc: &Document,
    pages: &std::collections::BTreeSet<&str>,
    parents: &BTreeMap<&str, &str>,
    edited: &[&str],
) -> bool {
    for page in &doc.pages {
        if pages.contains(page.id.as_str()) {
            continue;
        }
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            if let Some(connector) = &node.connector {
                for endpoint in [
                    connector.from.node_id.as_deref(),
                    connector.to.node_id.as_deref(),
                ]
                .into_iter()
                .flatten()
                {
                    if edited
                        .iter()
                        .any(|id| inside_edited_subtree(parents, endpoint, id))
                    {
                        return true;
                    }
                }
            }
            stack.extend(node.children.iter().map(String::as_str));
        }
    }
    false
}
fn each_page_node<'a>(
    doc: &'a Document,
    pages: Option<&std::collections::BTreeSet<&str>>,
    mut visit: impl FnMut(&'a str, &'a Node) -> bool,
) -> bool {
    for page in &doc.pages {
        if pages.is_some_and(|set| !set.contains(page.id.as_str())) {
            continue;
        }
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        let mut guard = 0usize;
        while let Some(id) = stack.pop() {
            guard += 1;
            if guard > doc.nodes.len() {
                return false;
            }
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            if !visit(id, node) {
                return false;
            }
            stack.extend(node.children.iter().map(String::as_str));
        }
    }
    true
}
fn inside_edited_subtree(parents: &BTreeMap<&str, &str>, endpoint: &str, edited: &str) -> bool {
    let mut cursor = endpoint;
    loop {
        if cursor == edited {
            return true;
        }
        match parents.get(cursor) {
            Some(parent) => cursor = parent,
            None => return false,
        }
    }
}

pub fn patch_damage(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
) -> PatchDamage {
    patch_damage_impl(before, after, patch, None, false, DamageFacts::UNKNOWN)
}

/// Rendering supplies its actual default and embedded fonts. Logical text
/// boxes alone cannot certify damage: unwrapped glyphs can extend outside them.
pub(crate) fn patch_damage_with_fonts(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: &Fonts,
) -> PatchDamage {
    patch_damage_impl(
        before,
        after,
        patch,
        Some(fonts),
        false,
        DamageFacts::UNKNOWN,
    )
}

/// `patch_damage_with_fonts` for a caller holding proofs of absence that hold
/// for both revisions. Same answer; the gates they cover are not traversed.
pub(crate) fn patch_damage_indexed(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: &Fonts,
    facts: DamageFacts,
) -> PatchDamage {
    patch_damage_impl(before, after, patch, Some(fonts), false, facts)
}

/// The Engine has proved that only material changes on an already resolved
/// scene. Geometry, layout, effect support and backdrop isolation are unchanged.
/// Use that resolved placement on both sides; authored child coordinates under
/// auto-layout are not a paint certificate. No extra document clone is needed.
pub(crate) fn resolved_material_damage(
    resolved: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: &Fonts,
) -> PatchDamage {
    patch_damage_impl(
        resolved,
        resolved,
        patch,
        Some(fonts),
        true,
        DamageFacts::UNKNOWN,
    )
}

/// `resolved_material_damage` for a caller holding proofs of absence that hold
/// for `resolved`. Same answer; the gates they cover are not traversed.
pub(crate) fn resolved_material_damage_indexed(
    resolved: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: &Fonts,
    facts: DamageFacts,
) -> PatchDamage {
    patch_damage_impl(resolved, resolved, patch, Some(fonts), true, facts)
}

/// Exact old/new support for an already certified translation of a paint leaf
/// consumed by a stationary Sketch mask. The mask can suppress this damage
/// but cannot spread it. Use the lowered ancestors and the original effect
/// and stroke outsets rather than the visual bounds of the logical group.
pub(crate) fn resolved_mask_consumer_damage(
    doc: &Document,
    id: &str,
    transform: Transform,
    fonts: &Fonts,
) -> Option<PatchDamage> {
    let parents = crate::render_index::Parents::new(doc);
    let [old, new] = resolved_translation_bounds(doc, &parents, id, transform, fonts)?;
    let mut union = old;
    union_box(&mut union, new);
    Some(PatchDamage {
        full: false,
        reason: None,
        bounds: Some(bounds_rect(union)),
        rects: Some(vec![bounds_rect(old), bounds_rect(new)]),
        translation_only: Some(true),
    })
}

fn bounds_rect([x, y, right, bottom]: [f64; 4]) -> [f64; 4] {
    [x, y, right - x, bottom - y]
}

fn resolved_translation_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    transform: Transform,
    fonts: &Fonts,
) -> Option<[[f64; 4]; 2]> {
    let node = doc.nodes.get(id)?;
    let ancestors: Vec<_> = parents.ancestors(id).collect();
    let matrix = ancestors
        .iter()
        .rev()
        .try_fold(Transform::default(), |matrix, id| {
            Some(matrix.concat(doc.nodes.get(*id)?.transform))
        })?;
    let mut next = node.clone();
    next.transform = transform;
    let old = subtree_bounds_from(doc, id, matrix, Some(fonts), false)?;
    let new = subtree_bounds_node_observed(
        doc,
        id,
        matrix,
        Some(fonts),
        false,
        false,
        &mut |_, _| true,
        Some(&next),
        None,
    )?;
    if old
        .iter()
        .chain(new.iter())
        .any(|v| !v.is_finite() || v.abs() > 1e9)
    {
        return None;
    }
    Some([old, new])
}

/// A checked leaf-pose update preserves topology and resolved local geometry.
/// Borrow the existing parent index and evaluate only the old/new leaf paths.
/// Effects/masks on the affected path and any backdrop reading that isolation
/// keep the complete old damage derivation; no clip-box guess narrows support.
pub(crate) fn resolved_leaf_pose_damage(
    doc: &Document,
    parents: &crate::render_index::Parents,
    transforms: &BTreeMap<String, Transform>,
    fonts: &Fonts,
) -> Option<PatchDamage> {
    if transforms.is_empty() || transforms.len() > 16 {
        return None;
    }
    let contains = |ancestor: &str, child: &str| {
        if ancestor == child || parents.ancestors(child).any(|p| p == ancestor) {
            return true;
        }
        let root = parents.ancestors(child).last().unwrap_or(child);
        doc.pages
            .iter()
            .any(|p| p.id == ancestor && p.children.iter().any(|id| id == root))
    };
    for (id, node) in &doc.nodes {
        if node.effects.iter().any(|e| e.visible && e.kind == "noise") {
            return None;
        }
        if node.backdrop_effect().is_none() {
            continue;
        }
        let mut root = id.as_str();
        let mut scope = None;
        for parent in parents.ancestors(id) {
            if !doc.nodes.get(parent)?.passes_backdrop() {
                scope = Some(parent);
                break;
            }
            root = parent;
        }
        let scope = scope.or_else(|| {
            doc.pages
                .iter()
                .find(|p| p.children.iter().any(|id| id == root))
                .map(|p| p.id.as_str())
        })?;
        if transforms
            .keys()
            .any(|edited| contains(scope, edited) || contains(edited, scope))
        {
            return None;
        }
    }
    let mut union: Option<[f64; 4]> = None;
    let mut rects = Vec::new();
    let mut translation = true;
    for (id, transform) in transforms {
        let node = doc.nodes.get(id)?;
        if node.mask || node.component.is_some() || node.component_set || node.spatial.is_some() {
            return None;
        }
        // A container pose stays local when this node itself does not filter.
        // Child support still comes from the same subtree bounds oracle; a
        // visible effect on the container can sample outside that proof.
        if !node.render_children().is_empty()
            && (node.clip
                || node.boolean_operation.is_some()
                || node.effects.iter().any(|e| e.visible))
        {
            return None;
        }
        let has_effects = node.effects.iter().any(|e| e.visible);
        if has_effects
            && (node.kind != "vector"
                || node.blend != "normal"
                || node.path_offset != 0.
                || node.vector_brush.is_some()
                || node.derived_path.is_some()
                || node.strokes.iter().any(|s| s.visible)
                || !node.fills.iter().any(|p| p.visible)
                || node
                    .effects
                    .iter()
                    .any(|e| e.visible && e.kind != "inner-shadow"))
        {
            return None;
        }
        let ancestors: Vec<_> = parents.ancestors(id).collect();
        let mut matrix = Transform::default();
        for id in ancestors.into_iter().rev() {
            let n = doc.nodes.get(id)?;
            if n.mask || n.effects.iter().any(|e| e.visible) || n.boolean_operation.is_some() {
                return None;
            }
            matrix = matrix.concat(n.transform);
        }
        let bounds = if has_effects {
            // An inner shadow multiplies its coverage by the original plane's
            // alpha. Even a stack cannot paint outside the filled path. Its
            // sampling support is still required when rasterizing these pixels.
            let (path, _) = node.paths().ok()?;
            let support = |pose| {
                let b = crate::bounds::path_bounds(&path, matrix.concat(pose))?;
                Some([b.x - 2., b.y - 2., b.x + b.width + 2., b.y + b.height + 2.])
            };
            [support(node.transform)?, support(*transform)?]
        } else {
            let before = subtree_bounds_from(doc, id, matrix, Some(fonts), false)?;
            let mut next = node.clone();
            next.transform = *transform;
            let after = subtree_bounds_node_observed(
                doc,
                id,
                matrix,
                Some(fonts),
                false,
                false,
                &mut |_, _| true,
                Some(&next),
                None,
            )?;
            [before, after]
        };
        for bounds in bounds {
            if bounds.iter().any(|v| !v.is_finite() || v.abs() > 1e9) {
                return None;
            }
            if let Some(union) = &mut union {
                union_box(union, bounds)
            } else {
                union = Some(bounds)
            }
            rects.push([
                bounds[0],
                bounds[1],
                bounds[2] - bounds[0],
                bounds[3] - bounds[1],
            ]);
        }
        translation &= node.transform.0[..4]
            .iter()
            .zip(transform.0)
            .all(|(a, b)| a.to_bits() == b.to_bits());
    }
    let bounds = union?;
    Some(PatchDamage {
        full: false,
        reason: None,
        bounds: Some([
            bounds[0],
            bounds[1],
            bounds[2] - bounds[0],
            bounds[3] - bounds[1],
        ]),
        rects: Some(rects),
        translation_only: translation.then_some(true),
    })
}

// Each moved leaf contributes its old and new footprint to the bounded
// 256-rect certificate (coalescing into union sub-spans above 256 rects).
// Matches frontend MAX_TRANSITION_IDS = 4096 so 500-item batch drags stay O(edited).
pub(crate) const MAX_INDEXED_POSE_NODES: usize = 4096;

/// Fast-path exact leaf-pose damage using the cached `RenderIndex`.
/// Handles finite `background-blur` readers in O(edited + blurs) instead of
/// rebuilding whole-document parent maps, while preserving exact equivalence
/// with `patch_damage_with_fonts` and failing closed (`None`) on any complex
/// topology, connector, repeat, noise, glass, mask chain, or moving blur.
pub(crate) fn resolved_leaf_pose_damage_indexed(
    doc: &Document,
    index: &crate::render_index::RenderIndex,
    transforms: &BTreeMap<String, Transform>,
    fonts: &Fonts,
) -> Option<PatchDamage> {
    if transforms.is_empty() || transforms.len() > MAX_INDEXED_POSE_NODES {
        return None;
    }
    if index.has_noise || index.has_glass_backdrop {
        return None;
    }
    let has_blurs = !index.background_blurs.is_empty();
    // For a large selection, never walk a reader chain per moved node or
    // derive bounds under a parent that might itself move in this patch.
    let batch = transforms.len() > 16;
    if batch
        && (has_blurs
            || !index.simple_page_tree
            || index.has_repeats
            || index.has_connectors
            || !index.sketch_mask_owners.is_empty())
    {
        return None;
    }
    if has_blurs && (!index.simple_page_tree || index.has_connectors || index.has_repeats) {
        return None;
    }
    let parents = &index.parents;
    let page_of = |id: &str| -> Option<&str> {
        let root = parents.ancestors(id).last().unwrap_or(id);
        index.page_of_root.get(root).map(String::as_str)
    };
    let contains = |ancestor: &str, child: &str| -> bool {
        ancestor == child
            || parents.ancestors(child).any(|p| p == ancestor)
            || page_of(child) == Some(ancestor)
    };
    let bounds_with_parents = |id: &str| -> Option<[f64; 4]> {
        let ancestors: Vec<_> = parents.ancestors(id).collect();
        let mut matrix = Transform::default();
        for anc in ancestors.into_iter().rev() {
            matrix = matrix.concat(doc.nodes.get(anc)?.transform);
        }
        subtree_bounds_from(doc, id, matrix, Some(fonts), false)
    };
    let push_rect = |rects: &mut Vec<[f64; 4]>, union: &mut Option<[f64; 4]>, bounds: [f64; 4]| {
        if let Some(u) = union {
            union_box(u, bounds);
        } else {
            *union = Some(bounds);
        }
        let rect = [
            bounds[0],
            bounds[1],
            bounds[2] - bounds[0],
            bounds[3] - bounds[1],
        ];
        if !rects.contains(&rect) {
            rects.push(rect);
        }
        if rects.len() > 256 {
            let mut merged = bounds;
            for r in rects.iter() {
                union_box(&mut merged, [r[0], r[1], r[0] + r[2], r[1] + r[3]]);
            }
            *rects = vec![[
                merged[0],
                merged[1],
                merged[2] - merged[0],
                merged[3] - merged[1],
            ]];
        }
    };
    let mut edited_pages = std::collections::HashSet::new();
    let mut union: Option<[f64; 4]> = None;
    let mut rects = Vec::new();
    let mut translation = true;
    for (id, transform) in transforms {
        let node = doc.nodes.get(id)?;
        if node.mask || node.component.is_some() || node.component_set || node.spatial.is_some() {
            return None;
        }
        if batch
            && (!matches!(node.kind.as_str(), "rectangle" | "ellipse")
                || !node.children.is_empty()
                || node.effects.iter().any(|effect| effect.visible)
                || node.transform.0[..4]
                    .iter()
                    .zip(transform.0)
                    .any(|(a, b)| a.to_bits() != b.to_bits()))
        {
            return None;
        }
        if has_blurs
            && (node.component.is_some() || node.component_set || index.in_sketch_mask_chain(id))
        {
            return None;
        }
        if !node.render_children().is_empty()
            && (node.clip
                || node.boolean_operation.is_some()
                || node.effects.iter().any(|e| e.visible))
        {
            return None;
        }
        let has_effects = node.effects.iter().any(|e| e.visible);
        if has_effects
            && (node.kind != "vector"
                || node.blend != "normal"
                || node.path_offset != 0.
                || node.vector_brush.is_some()
                || node.derived_path.is_some()
                || node.strokes.iter().any(|s| s.visible)
                || !node.fills.iter().any(|p| p.visible)
                || node
                    .effects
                    .iter()
                    .any(|e| e.visible && e.kind != "inner-shadow"))
        {
            return None;
        }
        if has_blurs {
            edited_pages.insert(page_of(id)?);
        }
        let ancestors: Vec<_> = parents.ancestors(id).collect();
        let mut matrix = Transform::default();
        for anc in ancestors.into_iter().rev() {
            let n = doc.nodes.get(anc)?;
            if n.mask
                || n.effects.iter().any(|e| e.visible)
                || n.boolean_operation.is_some()
                || n.component.is_some()
                || n.component_set
                || n.spatial.is_some()
            {
                return None;
            }
            if (has_blurs || batch)
                && (n.layout.is_some()
                    || n.sizing.as_ref().is_some_and(|s| {
                        matches!(s.width, crate::layout::SizeMode::Hug)
                            || matches!(s.height, crate::layout::SizeMode::Hug)
                    })
                    || doc.mask_child(n).is_some())
            {
                return None;
            }
            matrix = matrix.concat(n.transform);
        }
        let bounds = if has_effects {
            let (path, _) = node.paths().ok()?;
            let support = |pose| {
                let b = crate::bounds::path_bounds(&path, matrix.concat(pose))?;
                Some([b.x - 2., b.y - 2., b.x + b.width + 2., b.y + b.height + 2.])
            };
            [support(node.transform)?, support(*transform)?]
        } else {
            let before = subtree_bounds_from(doc, id, matrix, Some(fonts), false)?;
            let mut next = node.clone();
            next.transform = *transform;
            let after = subtree_bounds_node_observed(
                doc,
                id,
                matrix,
                Some(fonts),
                false,
                false,
                &mut |_, _| true,
                Some(&next),
                None,
            )?;
            [before, after]
        };
        for b in bounds {
            if b.iter().any(|v| !v.is_finite() || v.abs() > 1e9) {
                return None;
            }
            push_rect(&mut rects, &mut union, b);
        }
        translation &= node.transform.0[..4]
            .iter()
            .zip(transform.0)
            .all(|(a, b)| a.to_bits() == b.to_bits());
    }
    if !index.background_blurs.is_empty() {
        let mut candidates: Vec<(&str, [f64; 4], bool)> = Vec::new();
        for blur_id in &index.background_blurs {
            let Some(blur_page) = page_of(blur_id) else {
                continue;
            };
            if !edited_pages.contains(blur_page) {
                continue;
            }
            if transforms.keys().any(|edited| contains(edited, blur_id)) {
                return None;
            }
            let mut scope = None;
            for anc in parents.ancestors(blur_id) {
                if !doc.nodes.get(anc)?.passes_backdrop() {
                    scope = Some(anc);
                    break;
                }
            }
            let scope = scope.unwrap_or(blur_page);
            if !transforms
                .keys()
                .any(|edited| contains(scope, edited) || contains(edited, scope))
            {
                continue;
            }
            if candidates.len() >= 512 {
                return None;
            }
            let read = bounds_with_parents(blur_id)?;
            if !read.iter().all(|v| v.is_finite() && v.abs() <= 1e9) {
                return None;
            }
            candidates.push((blur_id.as_str(), read, false));
        }
        loop {
            let mut expanded = false;
            for (blur_id, read, activated) in &mut candidates {
                if *activated {
                    continue;
                }
                if rects.iter().any(|dirty| {
                    dirty[0] <= read[2]
                        && dirty[0] + dirty[2] >= read[0]
                        && dirty[1] <= read[3]
                        && dirty[1] + dirty[3] >= read[1]
                }) {
                    push_rect(&mut rects, &mut union, *read);
                    for anc_id in parents.ancestors(blur_id) {
                        let Some(anc) = doc.nodes.get(anc_id) else {
                            break;
                        };
                        if subtree_retemplates(anc) || doc.mask_child(anc).is_some() {
                            let anc_bounds = bounds_with_parents(anc_id)?;
                            if !anc_bounds.iter().all(|v| v.is_finite() && v.abs() <= 1e9) {
                                return None;
                            }
                            push_rect(&mut rects, &mut union, anc_bounds);
                        }
                    }
                    *activated = true;
                    expanded = true;
                }
            }
            if !expanded {
                break;
            }
        }
    }
    let bounds = union?;
    Some(PatchDamage {
        full: false,
        reason: None,
        bounds: Some([
            bounds[0],
            bounds[1],
            bounds[2] - bounds[0],
            bounds[3] - bounds[1],
        ]),
        rects: Some(rects),
        translation_only: translation.then_some(true),
    })
}

/// Backdrops read their nearest isolated ancestor (or page). An edit in a
/// different scope cannot reach them. Ancestor edits remain conservative since
/// they may change isolation or move the entire dependent subtree.
fn backdrop_reads_edited_scope(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    backdrop: &str,
    edited: &[&str],
) -> bool {
    let mut root = backdrop;
    let scope = loop {
        if let Some(parent) = parents.get(root).copied() {
            if doc.nodes.get(parent).is_none_or(|n| !n.passes_backdrop()) {
                break Some(parent);
            }
            root = parent;
        } else {
            break doc
                .pages
                .iter()
                .find(|p| p.children.iter().any(|id| id == root))
                .map(|p| p.id.as_str());
        }
    };
    let Some(scope) = scope else {
        return true;
    };
    let contains = |ancestor: &str, child: &str| {
        let mut at = child;
        loop {
            if at == ancestor {
                return true;
            }
            if let Some(parent) = parents.get(at).copied() {
                at = parent;
            } else {
                return doc
                    .pages
                    .iter()
                    .any(|p| p.id == ancestor && p.children.iter().any(|id| id == at));
            }
        }
    };
    edited
        .iter()
        .any(|id| doc.nodes.contains_key(*id) && (contains(scope, id) || contains(id, scope)))
}

pub(crate) fn has_unbounded_backdrop_for_patch(
    doc: &Document,
    patch: &crate::editing::DocumentPatch,
) -> bool {
    let lenses: Vec<_> = doc
        .nodes
        .iter()
        .filter(|(_, n)| {
            n.backdrop_effect()
                .is_some_and(|e| e.kind != "background-blur")
        })
        .collect();
    if lenses.is_empty() {
        return false;
    }
    let parents = parent_index(doc);
    let edited: Vec<_> = patch.nodes.keys().map(String::as_str).collect();
    lenses
        .into_iter()
        .any(|(id, _)| backdrop_reads_edited_scope(doc, &parents, id, &edited))
}

pub(crate) fn displaced_child_permutation_ids(a: &[String], b: &[String]) -> Option<Vec<String>> {
    if a.len() != b.len() || a.len() < 2 {
        return None;
    }
    let mut pos_in_b = std::collections::HashMap::with_capacity(b.len());
    for (i, id) in b.iter().enumerate() {
        pos_in_b.insert(id.as_str(), i);
    }
    if pos_in_b.len() != b.len() {
        return None;
    }
    let mut seq = Vec::with_capacity(a.len());
    for id in a {
        seq.push(*pos_in_b.get(id.as_str())?);
    }
    let mut tails = vec![0usize; a.len()];
    let mut tail_idx = vec![0usize; a.len()];
    let mut prev_idx = vec![usize::MAX; a.len()];
    let mut length = 0usize;
    for (i, &val) in seq.iter().enumerate() {
        let lo = tails[..length].partition_point(|&x| x < val);
        tails[lo] = val;
        tail_idx[lo] = i;
        if lo > 0 {
            prev_idx[i] = tail_idx[lo - 1];
        }
        if lo == length {
            length += 1;
        }
    }
    if length == a.len() {
        return Some(Vec::new());
    }
    let mut stationary = vec![false; a.len()];
    let mut cur = tail_idx[length - 1];
    while cur != usize::MAX {
        stationary[cur] = true;
        cur = prev_idx[cur];
    }
    Some(
        a.iter()
            .enumerate()
            .filter_map(|(i, id)| (!stationary[i]).then(|| id.clone()))
            .collect(),
    )
}

fn has_mask_semantic(n: &Node) -> bool {
    n.mask || n.mask_chain.is_some() || crate::sketch_fade::active(n)
}

fn isolated_stroke_leaf(stroke: &Node) -> bool {
    stroke.kind == "vector"
        && stroke.network.is_some()
        && stroke.children.is_empty()
        && !has_mask_semantic(stroke)
        && stroke.spatial.is_none()
        && stroke.component.is_none()
        && !stroke.component_set
        && stroke.connector.is_none()
        && stroke.effects.is_empty()
}

// Freehand commits append a new root and undo removes that same final root.
// Only its own paint can change when the existing stack is identical. Leave
// masks, reparenting, and mixed edits on the structural invalidation path.
fn isolated_page_stroke(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
) -> bool {
    if patch.nodes.len() != 1 || before.pages.len() != after.pages.len() {
        return false;
    }
    let Some((id, next)) = patch.nodes.first_key_value() else {
        return false;
    };
    let (short, long) = if next.is_some() {
        (before, after)
    } else {
        (after, before)
    };
    let Some(stroke) = long.nodes.get(id) else {
        return false;
    };
    if short.nodes.contains_key(id) || !isolated_stroke_leaf(stroke) {
        return false;
    }
    let mut found = false;
    for (old, new) in short.pages.iter().zip(&long.pages) {
        if old == new {
            continue;
        }
        if found
            || new.children.last() != Some(id)
            || new.children.len() != old.children.len() + 1
            || !new.children.starts_with(&old.children)
            || old
                .children
                .iter()
                .any(|root| short.nodes.get(root).is_none_or(has_mask_semantic))
        {
            return false;
        }
        let mut prior = new.clone();
        prior.children.pop();
        if &prior != old {
            return false;
        }
        found = true;
    }
    found
}

// Appending one painted vector to an existing plain artboard (or undoing
// that append) changes the parent's child list, not its own pixels. Omit
// only that structural record. The existing leaf bounds, background readers,
// pattern consumers, transform and dependency checks still run below.
fn stroke_list_only_frame<'a>(
    before: &Document,
    after: &Document,
    patch: &'a crate::editing::DocumentPatch,
) -> Option<&'a str> {
    if patch.nodes.len() != 2 || !patch.fields.is_empty() {
        return None;
    }
    let (id, next) = patch
        .nodes
        .iter()
        .find(|(id, _)| before.nodes.contains_key(*id) != after.nodes.contains_key(*id))?;
    let (short, long) = if next.is_some() {
        (before, after)
    } else {
        (after, before)
    };
    let stroke = long.nodes.get(id)?;
    if short.nodes.contains_key(id) || !isolated_stroke_leaf(stroke) || stroke.instance.is_some() {
        return None;
    }
    let frame_id = patch.nodes.keys().find(|key| *key != id)?;
    let old = short.nodes.get(frame_id)?;
    let new = long.nodes.get(frame_id)?;
    if old.kind != "frame"
        || !old.visible
        || !old.clip
        || old.opacity != 1.
        || old.blend != "normal"
        || has_mask_semantic(old)
        || old.boolean_operation.is_some()
        || old.component.is_some()
        || old.component_set
        || old.instance.is_some()
        || old.spatial.is_some()
        || old.layout.is_some()
        || old.sizing.is_some()
        || !old.effects.is_empty()
        || old.children.is_empty()
        || new.children.len() != old.children.len() + 1
        || new.children.last() != Some(id)
        || !short
            .pages
            .iter()
            .any(|p| p.children.len() == 1 && p.children.first() == Some(frame_id))
        || crate::sketch_smart_layout::has_model(short, old)
        || crate::sketch_smart_layout::has_model(long, new)
        || old.children.iter().any(|key| {
            short
                .nodes
                .get(key)
                .is_none_or(|node| has_mask_semantic(node) || crate::sketch_masks::starts(node))
        })
    {
        return None;
    }
    let mut expected = old.clone();
    expected.children.push(id.clone());
    (&expected == new).then_some(frame_id.as_str())
}

fn patch_damage_impl(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: Option<&Fonts>,
    resolved_material: bool,
    facts: DamageFacts,
) -> PatchDamage {
    let full = |reason: &'static str| PatchDamage {
        translation_only: None,
        full: true,
        reason: Some(reason),
        bounds: None,
        rects: None,
    };
    // Doc-level state repaints everything when it *changes*: colour
    // settings, the design system (shared styles/variables), animation
    // clips, and any structural field beyond the document name. The mere
    // presence of colour settings, inert Sketch source metadata, or
    // animation clips does not make a local edit global.
    if before.color_management != after.color_management {
        return full("doc-level:color-management");
    }
    if before.design_system != after.design_system {
        return full("doc-level:design-system");
    }
    if before.animations != after.animations {
        return full("doc-level:animations-changed");
    }
    let mut page_reordered_roots: Vec<String> = Vec::new();
    let mut final_page_stroke = false;
    for k in patch.fields.keys() {
        match k.as_str() {
            "name" | "reviews" => {}
            "pages" => {
                // patch.nodes already identifies the stroke. Keep the usual
                // bounds, dependency, and tile-budget checks below.
                if isolated_page_stroke(before, after, patch) {
                    final_page_stroke = true;
                    continue;
                }
                if before.pages.len() != after.pages.len() {
                    return full("doc-level:structural-field");
                }
                for (bp, ap) in before.pages.iter().zip(&after.pages) {
                    if bp.id != ap.id || bp.background != ap.background {
                        return full("doc-level:structural-field");
                    }
                    if bp.children != ap.children {
                        let Some(displaced) =
                            displaced_child_permutation_ids(&bp.children, &ap.children)
                        else {
                            return full("doc-level:structural-field");
                        };
                        if displaced.is_empty()
                            || bp.children.iter().any(|cid| {
                                before.nodes.get(cid).is_none_or(has_mask_semantic)
                                    || after.nodes.get(cid).is_none_or(has_mask_semantic)
                            })
                        {
                            return full("doc-level:structural-field");
                        }
                        page_reordered_roots.extend(displaced);
                    }
                }
                if page_reordered_roots.is_empty() {
                    return full("doc-level:structural-field");
                }
            }
            _ => return full("doc-level:structural-field"),
        }
    }
    let mut expanded_node_ids: Vec<String> = page_reordered_roots;
    let stroke_parent = stroke_list_only_frame(before, after, patch);
    for (id, next_opt) in &patch.nodes {
        if stroke_parent == Some(id.as_str()) {
            continue;
        }
        if let (Some(old), Some(next)) = (before.nodes.get(id), next_opt.as_ref())
            && old.children != next.children
            && old
                .layout
                .as_ref()
                .is_none_or(|l| l.mode == crate::layout::Flow::None)
            && next
                .layout
                .as_ref()
                .is_none_or(|l| l.mode == crate::layout::Flow::None)
            && !crate::sketch_smart_layout::has_model(before, old)
            && !crate::sketch_smart_layout::has_model(after, next)
            && old.boolean_operation.is_none()
            && next.boolean_operation.is_none()
            && old.component.is_none()
            && !old.component_set
            && !old.children.iter().any(|cid| {
                before
                    .nodes
                    .get(cid)
                    .is_none_or(crate::sketch_masks::starts)
                    || after.nodes.get(cid).is_none_or(crate::sketch_masks::starts)
            })
            && let Some(displaced) = displaced_child_permutation_ids(&old.children, &next.children)
            && !displaced.is_empty()
            && displaced.iter().all(|cid| {
                before.nodes.get(cid).is_some_and(|n| !has_mask_semantic(n))
                    && after.nodes.get(cid).is_some_and(|n| !has_mask_semantic(n))
            })
        {
            let mut probe = old.clone();
            probe.children = next.children.clone();
            if &probe == next {
                expanded_node_ids.extend(displaced);
                continue;
            }
        }
        expanded_node_ids.push(id.clone());
    }
    // Editing a pattern fill's source node (or its descendants) must also dirty
    // any node consuming that source via a `kind == "pattern"` fill or stroke.
    let mut pattern_dependents = Vec::new();
    for (candidate_id, candidate) in after.nodes.iter() {
        let uses_pattern = candidate
            .fills
            .iter()
            .chain(candidate.strokes.iter().map(|s| &s.paint))
            .any(|p| p.kind == "pattern" && p.source_node_id.is_some());
        if uses_pattern {
            pattern_dependents.push(candidate_id.clone());
        }
    }
    if !pattern_dependents.is_empty() {
        expanded_node_ids.extend(pattern_dependents);
    }
    expanded_node_ids.sort_unstable();
    expanded_node_ids.dedup();
    let edited_ids: Vec<&str> = expanded_node_ids.iter().map(String::as_str).collect();
    let same_document = std::ptr::eq(before, after);
    let scoped_pages = edited_pages(before, &edited_ids).and_then(|mut pages| {
        if same_document {
            return Some(pages);
        }
        let after_pages = edited_pages(after, &edited_ids)?;
        pages.extend(after_pages);
        Some(pages)
    });
    let before_context = DamageContext::new(before, scoped_pages.as_ref());
    let after_context = (!same_document).then(|| DamageContext::new(after, scoped_pages.as_ref()));
    let parents_before = &before_context.parents;
    let parents_after = &after_context.as_ref().unwrap_or(&before_context).parents;
    // An edit can only repaint outside its own subtree when geometry
    // propagates up the ancestor chain: an auto-layout frame reflows when a
    // descendant's outer size changes, and a hug-sized frame resizes with
    // its content. Constraints reposition a child only after its parent
    // resizes, which itself requires such a chain — so the edited node's
    // own layout/constraints never escape its subtree bounds, and a layout
    // frame elsewhere in the document cannot move a pixel of this edit.
    // The previous whole-document gate turned every real scene containing a
    // single auto-layout frame into a full repaint per keystroke.
    let propagation_chain = |doc: &Document, parents: &BTreeMap<&str, &str>, id: &str| {
        let mut current = parents.get(id).copied();
        while let Some(node_id) = current {
            let Some(node) = doc.nodes.get(node_id) else {
                return true;
            };
            if node
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != crate::layout::Flow::None)
                || node.sizing.as_ref().is_some_and(|s| {
                    matches!(s.width, crate::layout::SizeMode::Hug)
                        || matches!(s.height, crate::layout::SizeMode::Hug)
                })
            {
                return true;
            }
            current = parents.get(node_id).copied();
        }
        false
    };
    // Component definitions (and any descendants inside them) are mirrored into
    // every instance, so editing one repaints wherever instances live. Instance
    // edits apply inside the instance's own subtree and stay bounded by its
    // before/after bounds.
    // Connectors redraw outside the edited subtree when an attached endpoint
    // moves. Ordinary backdrop blur has finite read support in the
    // propagation below; glass/refraction keeps the full fallback until its
    // nonlocal sampling dependency has a separate certificate.
    let edited: Vec<&str> = edited_ids;
    let glass = |doc: &Document, parents: &BTreeMap<&str, &str>| {
        let mut hit = false;
        let _ = each_page_node(doc, scoped_pages.as_ref(), |id, n| {
            if n.backdrop_effect()
                .is_some_and(|e| e.kind != "background-blur")
                && backdrop_reads_edited_scope(doc, parents, id, &edited)
            {
                hit = true;
                return false;
            }
            true
        });
        hit
    };
    fn attached_endpoints<'a>(
        doc: &'a Document,
        pages: Option<&std::collections::BTreeSet<&str>>,
    ) -> Vec<&'a str> {
        let mut endpoints = Vec::new();
        let _ = each_page_node(doc, pages, |_id, n| {
            if let Some(connector) = &n.connector {
                if let Some(id) = connector.from.node_id.as_deref() {
                    endpoints.push(id);
                }
                if let Some(id) = connector.to.node_id.as_deref() {
                    endpoints.push(id);
                }
            }
            true
        });
        endpoints.sort_unstable();
        endpoints.dedup();
        endpoints
    }
    // A proof of absence leaves each gate nothing to find. Without one the
    // gate runs, and runs once when both revisions are the same document: it is
    // a pure function of the revision and would answer twice the same.
    let no_connectors = facts.no_connectors;
    let attached_before = if no_connectors {
        Vec::new()
    } else {
        attached_endpoints(before, scoped_pages.as_ref())
    };
    let attached_after = if no_connectors || same_document {
        Vec::new()
    } else {
        attached_endpoints(after, scoped_pages.as_ref())
    };
    if !no_connectors
        && scoped_pages.as_ref().is_some_and(|pages| {
            foreign_connector_targets(before, pages, &parents_before, &edited)
                || (!same_document
                    && foreign_connector_targets(after, pages, &parents_after, &edited))
        })
    {
        return full("attached-endpoint");
    }
    if !facts.no_glass
        && (glass(before, &parents_before) || (!same_document && glass(after, &parents_after)))
    {
        // Non-background-blur backdrop sampling has no finite read
        // certificate yet.
        return full("glass-effect");
    }
    let pure_child_order = |id: &str| {
        let (Some(old), Some(new)) = (before.nodes.get(id), after.nodes.get(id)) else {
            return false;
        };
        if old.children == new.children
            || old
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != crate::layout::Flow::None)
            || new
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != crate::layout::Flow::None)
            || crate::sketch_smart_layout::has_model(before, old)
            || crate::sketch_smart_layout::has_model(after, new)
        {
            return false;
        }
        if displaced_child_permutation_ids(&old.children, &new.children).is_none() {
            return false;
        }
        let mut probe = old.clone();
        probe.children = new.children.clone();
        &probe == new
    };
    for id in &edited {
        if is_in_component_definition(before, &parents_before, id)
            || is_in_component_definition(after, &parents_after, id)
        {
            return full("component-definition");
        }
        if has_spatial_chain(before, &parents_before, id)
            || has_spatial_chain(after, &parents_after, id)
        {
            return full("spatial-3d");
        }
        if !resolved_material
            && !pure_child_order(id)
            && (propagation_chain(before, &parents_before, id)
                || propagation_chain(after, &parents_after, id))
        {
            return full("propagation-chain");
        }
        if attached_before
            .iter()
            .any(|ep| inside_edited_subtree(&parents_before, ep, id))
            || attached_after
                .iter()
                .any(|ep| inside_edited_subtree(&parents_after, ep, id))
        {
            return full("attached-endpoint");
        }
    }
    // A mask re-clips its following siblings, so an edit inside a masked
    // chain (or on the mask itself) must repaint the whole chain — bounded
    // subtree damage cannot express that.
    let masked_chain = |doc: &Document, parents: &BTreeMap<&str, &str>, id: &str| {
        let mut current = Some(id);
        while let Some(node_id) = current {
            if doc.nodes.get(node_id).is_some_and(|n| n.mask)
                && (!resolved_material
                    || parents
                        .get(node_id)
                        .and_then(|parent| doc.nodes.get(*parent))
                        .is_none())
            {
                return true;
            }
            current = parents.get(node_id).copied();
        }
        false
    };
    // A resolved material edit cannot move a mask or its consumers. The
    // ancestor accumulation below encloses the entire consuming container.
    // Page-root masks have no such container and retain the full fallback.
    if edited.iter().any(|id| {
        masked_chain(before, &parents_before, id) || masked_chain(after, &parents_after, id)
    }) {
        return full("masked-chain");
    }
    let ops: Vec<_> = edited
        .iter()
        .map(|id| Op::SetTransform {
            id: (*id).to_owned(),
            matrix: Transform::default().0,
        })
        .collect();
    if ops.is_empty() {
        return PatchDamage {
            translation_only: None,
            full: false,
            reason: None,
            bounds: None,
            rects: None,
        };
    }
    let before_map = before_context.including_pages();
    let after_map = after_context
        .as_ref()
        .unwrap_or(&before_context)
        .including_pages();
    // This passive leaf writes only through its unchanged coverage mask.
    // Its upstream sampling halo remains in compilation, and the ordinary
    // dependency walk still expands damage for later consumers and ancestors.
    let backdrop_write = if resolved_material && patch.nodes.len() == 1 {
        patch.nodes.first_key_value().and_then(|(id, next)| {
            let old = before.nodes.get(id)?;
            if !old.children.is_empty()
                || old.mask
                || old.passes_backdrop()
                || !crate::derived_invalidation::sketch_backdrop_ramp_only(old, next.as_ref()?)
            {
                return None;
            }
            let mut shape = old.clone();
            shape.effects.clear();
            let matrix = parent_transform(before, before_map, id)?;
            subtree_bounds_node_observed(
                before,
                id,
                matrix,
                fonts,
                false,
                false,
                &mut |_, _| true,
                Some(&shape),
                None,
            )
            .map(|bounds| (id.as_str(), bounds))
        })
    } else {
        None
    };
    // A single stroke appended above every existing layer (or undo of that
    // append) cannot be an input to any earlier backdrop. The frame proof
    // also requires a sole page root with an unchanged, plain child stack.
    // Consumer expansion, including pattern fills, must still run first.
    let final_stroke = !same_document
        && !resolved_material
        && edited.len() == 1
        && (final_page_stroke || stroke_parent.is_some());
    let region = dirty_region_prepared(
        before,
        after,
        &ops,
        &TileGrid::new(1., [0.; 2], 512),
        [-1e9, -1e9, 2e9, 2e9],
        fonts,
        &before_map,
        &after_map,
        scoped_pages.as_ref(),
        backdrop_write,
        facts.no_background_blurs || final_stroke,
    );
    if region.full {
        return full(region.reason.unwrap_or("dirty-region:unbounded"));
    }
    let bounds = region
        .world_bounds
        .filter(|b| b.iter().all(|v| v.is_finite()) && b[2] >= 0. && b[3] >= 0.);
    if bounds.is_none() {
        return full("dirty-region:invalid-bounds");
    }
    PatchDamage {
        translation_only: None,
        full: false,
        reason: backdrop_write.is_some().then_some("sketch-backdrop-ramp"),
        bounds,
        rects: Some(region.world_rects),
    }
}

impl DirtyRegion {
    fn everything(reason: &'static str) -> Self {
        DirtyRegion {
            full: true,
            reason: Some(reason),
            world_bounds: None,
            world_rects: Vec::new(),
            tiles: Vec::new(),
        }
    }
}

fn full() -> DirtyRegion {
    DirtyRegion {
        full: false,
        reason: None,
        // Empty union sentinel: min corners at +inf, max corners at -inf.
        world_bounds: Some([
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ]),
        world_rects: Vec::new(),
        tiles: Vec::new(),
    }
}

#[cfg(test)]
std::thread_local! {
    // A source-construction counter, not physical allocation or elapsed time.
    static PARENT_MAP_CONSTRUCTIONS: std::cell::Cell<usize> = std::cell::Cell::new(0);
    static INDEXED_NODES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
#[cfg(not(test))]
fn note_indexed() {}
#[cfg(test)]
fn note_indexed() {
    INDEXED_NODES.with(|count| count.set(count.get() + 1));
}

/// child id -> parent id, from page children lists and node children lists.
fn parent_map_pages<'a>(
    doc: &'a Document,
    only: Option<&std::collections::BTreeSet<&'a str>>,
) -> BTreeMap<&'a str, &'a str> {
    #[cfg(test)]
    PARENT_MAP_CONSTRUCTIONS.with(|count| count.set(count.get() + 1));
    let mut map = BTreeMap::new();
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
            note_indexed();
            for child in &node.children {
                map.insert(child.as_str(), id);
                stack.push(child.as_str());
            }
        }
    }
    map
}
fn parent_map(doc: &Document) -> BTreeMap<&str, &str> {
    #[cfg(test)]
    PARENT_MAP_CONSTRUCTIONS.with(|count| count.set(count.get() + 1));
    fn add<'a>(map: &mut BTreeMap<&'a str, &'a str>, children: &'a [String], parent: &'a str) {
        for child in children {
            map.insert(child.as_str(), parent);
        }
    }
    let mut map = BTreeMap::new();
    for page in &doc.pages {
        add(&mut map, &page.children, &page.id);
        if let Some(node) = doc.nodes.get(&page.id) {
            add(&mut map, &node.children, &page.id);
        }
    }
    for (id, node) in &doc.nodes {
        add(&mut map, &node.children, id);
    }
    map
}

/// Effect support in page units, using the compiler's existing halo policy.
/// Effects consume the completed subtree, not just the node's own geometry.
fn effect_margin(n: &Node, m: Transform) -> f64 {
    n.effect_outset(m.max_scale())
}

/// Stroke allowance belongs only to this node's paths. Keep it separate from
/// effect support so neutral ancestors do not pad every descendant again.
fn stroke_margin(n: &Node, m: Transform) -> f64 {
    let mut strokes: f64 = 0.;
    for stroke in n.strokes.iter().filter(|s| s.visible) {
        let width = crate::individual_stroke::node_max_stroke_width(n, stroke)
            * crate::stroke::allowance_scale(stroke)
            * m.max_scale();
        if !width.is_finite() {
            return f64::NAN;
        }
        strokes = strokes.max(width);
    }
    strokes
}

fn union_box(a: &mut [f64; 4], b: [f64; 4]) {
    a[0] = a[0].min(b[0]);
    a[1] = a[1].min(b[1]);
    a[2] = a[2].max(b[2]);
    a[3] = a[3].max(b[3]);
}

/// World-space bounds of `id`'s whole subtree in the revision `doc`. Each
/// node's effects expand the union of its own geometry and completed children.
/// Invisible nodes still contribute bounds when they might become the
/// difference between revisions; the caller unions both revisions.
fn subtree_bounds_from(
    doc: &Document,
    id: &str,
    matrix: Transform,
    fonts: Option<&Fonts>,
    device: bool,
) -> Option<[f64; 4]> {
    subtree_bounds_observed(doc, id, matrix, fonts, device, false, &mut |_, _| true)
}
/// Render support in the layer's local coordinates, including glyph paths,
/// stroke joins, all child transforms and effect halos. Avoid an inverse
/// placement (or a full document clone) for an isolated opacity mask.
pub(crate) fn local_render_bounds(
    doc: &Document,
    node: &Node,
    fonts: &Fonts,
) -> Result<[f64; 4], String> {
    let mut local = node.clone();
    local.transform = Transform::default();
    let bounds = subtree_bounds_node_observed(
        doc,
        &node.id,
        Transform::default(),
        Some(fonts),
        true,
        false,
        &mut |_, _| crate::render_cancellation::checkpoint().is_ok(),
        Some(&local),
        None,
    );
    crate::render_cancellation::checkpoint()?;
    bounds.ok_or_else(|| "Unable to bound opacity mask content".into())
}

/// Shared conservative geometry oracle for the filter source planner.
pub(crate) fn render_bounds_map(
    doc: &Document,
    roots: &[String],
    camera: Transform,
    fonts: &Fonts,
) -> Result<HashMap<String, ([f64; 4], Transform)>, String> {
    render_bounds_map_with_paths(doc, roots, camera, fonts, None)
}

/// Existing local paths from the same resolved document are independent of
/// the camera. Borrow them when available, without retaining offscreen paths.
pub(crate) fn render_bounds_map_with_paths(
    doc: &Document,
    roots: &[String],
    camera: Transform,
    fonts: &Fonts,
    path_cache: Option<&HashMap<String, SharedPaths>>,
) -> Result<HashMap<String, ([f64; 4], Transform)>, String> {
    let mut result = HashMap::new();
    result
        .try_reserve(doc.nodes.len())
        .map_err(|_| "Zoom bounds allocation failed")?;
    for id in roots {
        let value = subtree_bounds_node_observed(
            doc,
            id,
            camera,
            Some(fonts),
            true,
            false,
            &mut |id, value| {
                if crate::render_cancellation::checkpoint().is_err() {
                    return false;
                }
                if let Some(value) = value {
                    result.insert(id.to_owned(), value);
                }
                true
            },
            None,
            path_cache,
        );
        if value.is_none() {
            crate::render_cancellation::checkpoint()?;
            return Err("Unable to bound zoom source geometry".into());
        }
    }
    Ok(result)
}

fn subtree_bounds_observed<F: FnMut(&str, Option<([f64; 4], Transform)>) -> bool>(
    doc: &Document,
    id: &str,
    matrix: Transform,
    fonts: Option<&Fonts>,
    device: bool,
    controls: bool,
    observe: &mut F,
) -> Option<[f64; 4]> {
    subtree_bounds_node_observed(
        doc, id, matrix, fonts, device, controls, observe, None, None,
    )
}
fn subtree_bounds_node_observed<F: FnMut(&str, Option<([f64; 4], Transform)>) -> bool>(
    doc: &Document,
    id: &str,
    matrix: Transform,
    fonts: Option<&Fonts>,
    device: bool,
    controls: bool,
    observe: &mut F,
    override_node: Option<&Node>,
    path_cache: Option<&HashMap<String, SharedPaths>>,
) -> Option<[f64; 4]> {
    if !observe(id, None) {
        return None;
    }
    let Some(node) = override_node.or_else(|| doc.nodes.get(id)) else {
        return None;
    };
    if node.spatial.is_some() {
        return None;
    }
    let m = matrix.concat(node.transform);
    if !m.0.iter().all(|v| v.is_finite())
        || ![node.width, node.height].iter().all(|v| v.is_finite())
    {
        return None;
    }
    let corners = [
        m.point(crate::math::Point::new(0., 0.)),
        m.point(crate::math::Point::new(node.width, 0.)),
        m.point(crate::math::Point::new(0., node.height)),
        m.point(crate::math::Point::new(node.width, node.height)),
    ];
    let halo = effect_margin(node, m);
    // Preserve the original operation order for this node's geometry,
    // including leaves: p +/- ((halo + strokes) + 2).
    let margin = if device {
        halo.ceil() + stroke_margin(node, m).ceil() + 4.
    } else {
        halo + stroke_margin(node, m) + 2.
    };
    if !margin.is_finite() || !halo.is_finite() || halo < 0. {
        return None;
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for p in corners {
        if !p.finite() {
            return None;
        }
        bounds[0] = bounds[0].min(p.x - margin);
        bounds[1] = bounds[1].min(p.y - margin);
        bounds[2] = bounds[2].max(p.x + margin);
        bounds[3] = bounds[3].max(p.y + margin);
    }
    // Include actual authored curve/glyph geometry as well as the
    // selection box. Curves and unwrapped text may extend outside W/H.
    // Page-background certificates may use a wider authored control hull.
    // Damage and zoom dependency oracles retain their original tight paths.
    // Unknown/generated curves keep the exact path builder below.
    let control = controls
        .then(|| crate::geometry_support::leaf_control_bounds(node, m))
        .flatten();
    let built;
    let paths = if let Some(actual) = control {
        let b = [
            f64::from(actual.x) - margin,
            f64::from(actual.y) - margin,
            f64::from(actual.right()) + margin,
            f64::from(actual.bottom()) + margin,
        ];
        if !b.iter().all(|v| v.is_finite()) {
            return None;
        }
        union_box(&mut bounds, b);
        None
    } else if node.kind == "text" {
        if node.text.is_empty() {
            None
        } else {
            let Some(fonts) = fonts else {
                return None;
            };
            let Ok(path) = fonts.node_path_shared(node) else {
                return None;
            };
            built = LocalPaths::Text(path);
            Some(&built)
        }
    } else if let Some(path) = path_cache.and_then(|paths| paths.get(id))
        && matches!(path.as_ref(), LocalPaths::Owned(_) | LocalPaths::Uniform(_))
    {
        Some(path.as_ref())
    } else {
        let Ok(paths) = node.local_paths() else {
            return None;
        };
        built = paths;
        Some(&built)
    };
    if let Some(paths) = paths {
        let (fill, stroke) = paths.pair();
        for path in [fill, stroke] {
            if let Some(actual) = crate::bounds::path_bounds(path, m) {
                let b = [
                    actual.x - margin,
                    actual.y - margin,
                    actual.x + actual.width + margin,
                    actual.y + actual.height + margin,
                ];
                if !b.iter().all(|v| v.is_finite()) {
                    return None;
                }
                union_box(&mut bounds, b);
            }
        }
    }
    if !bounds.iter().all(|v| v.is_finite()) {
        return None;
    }
    // Preserve conservative clip handling: do not crop to a logical box,
    // which need not enclose the actual clip path. Children are already
    // in world units, including their own effects; never transform twice.
    let mut children: Option<[f64; 4]> = None;
    for child in &node.children {
        let child = subtree_bounds_node_observed(
            doc, child, m, fonts, device, controls, observe, None, path_cache,
        )?;
        if let Some(children) = &mut children {
            union_box(children, child);
        } else {
            children = Some(child);
        }
    }
    // Rendering composites children before applying foreground effects.
    // The own geometry already has this halo; only the completed child
    // union still needs it. Expansion distributes over union, without
    // changing the original leaf arithmetic or adding ancestor stroke/AA.
    // None avoids expanding an empty +/-infinity child sentinel.
    if let Some(children) = children {
        let halo = if device { halo.ceil() + 4. } else { halo };
        let expanded = [
            children[0] - halo,
            children[1] - halo,
            children[2] + halo,
            children[3] + halo,
        ];
        if !expanded.iter().all(|v| v.is_finite()) {
            return None;
        }
        union_box(&mut bounds, expanded);
    }
    if !(bounds[2] - bounds[0]).is_finite() || !(bounds[3] - bounds[1]).is_finite() {
        return None;
    }
    observe(id, Some((bounds, m))).then_some(bounds)
}

fn subtree_bounds(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    id: &str,
    fonts: Option<&Fonts>,
) -> Option<[f64; 4]> {
    subtree_bounds_from(doc, id, parent_transform(doc, parents, id)?, fonts, false)
}

fn parent_transform(doc: &Document, parents: &BTreeMap<&str, &str>, id: &str) -> Option<Transform> {
    let mut ancestors = Vec::new();
    let mut cursor = id;
    while let Some(parent) = parents.get(cursor) {
        let Some(node) = doc.nodes.get(*parent) else {
            break;
        };
        if ancestors.len() >= doc.nodes.len() {
            return None;
        }
        ancestors.push(node.transform);
        cursor = parent;
    }
    Some(
        ancestors
            .into_iter()
            .rev()
            .fold(Transform::default(), Transform::concat),
    )
}

/// An empty pass-through container contributes no pixels of its own. Its
/// selection rectangle is UI metadata, not paint support. Keep all compositing,
/// masking and generated-geometry boundaries on the ordinary subtree oracle.
fn sparse_paint_container(n: &Node) -> bool {
    matches!(n.kind.as_str(), "group" | "frame")
        && n.visible
        && n.opacity == 1.
        && n.blend == "pass-through"
        && !n.clip
        && !n.mask
        && n.fills.is_empty()
        && n.strokes.is_empty()
        && n.effects.is_empty()
        && n.layout.is_none()
        && n.sizing.is_none()
        && n.constraints.is_none()
        && n.instance.is_none()
        && n.component.is_none()
        && n.repeat.is_none()
        && n.boolean_operation.is_none()
        && n.connector.is_none()
        && n.vector_brush.is_none()
        && n.dynamic_stroke.is_none()
        && n.text_path.is_none()
        && n.path_offset == 0.
        && n.derived_path.is_none()
        && n.network.is_none()
        && n.vector_geometry.is_none()
        && n.board.is_none()
}

/// A root's selection box is included unconditionally in page_paint_rects.
/// If that lower bound already covers this whole output, the full proof
/// cannot supply a background texel here. Decline only this optional request;
/// never publish the small box as complete page support or cache it as None.
/// Use the same zero-translation arithmetic then translation as the cached
/// page proof, including its existing per-root margin operation order.
pub(crate) fn page_background_can_sample(
    doc: &Document,
    page: &str,
    camera: Transform,
    translation: [f64; 2],
    output: crate::math::Rect,
) -> bool {
    let Some(page) = doc.pages.iter().find(|p| p.id == page) else {
        return true;
    };
    for id in &page.children {
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if sparse_paint_container(node) {
            continue;
        }
        let m = camera.concat(node.transform);
        let halo = effect_margin(node, m);
        let margin = halo.ceil() + stroke_margin(node, m).ceil() + 4.;
        if !halo.is_finite() || halo < 0. || !margin.is_finite() {
            continue;
        }
        let mut b = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for p in [
            crate::math::Point::new(0., 0.),
            crate::math::Point::new(node.width, 0.),
            crate::math::Point::new(0., node.height),
            crate::math::Point::new(node.width, node.height),
        ] {
            let p = m.point(p);
            if !p.finite() {
                return true;
            }
            b[0] = b[0].min(p.x - margin);
            b[1] = b[1].min(p.y - margin);
            b[2] = b[2].max(p.x + margin);
            b[3] = b[3].max(p.y + margin);
        }
        if b[0] + translation[0] <= f64::from(output.x)
            && b[1] + translation[1] <= f64::from(output.y)
            && b[2] + translation[0] >= f64::from(output.right())
            && b[3] + translation[1] >= f64::from(output.bottom())
        {
            return false;
        }
    }
    true
}

pub(crate) fn page_paint_support_known(doc: &Document) -> bool {
    // Marker geometry has its own support; the generic stroke-width margin
    // cannot certify an arbitrarily extended marker as empty background.
    if crate::stroke::has_markers(doc) {
        return false;
    }
    if doc.nodes.values().any(|n| {
        n.effects.iter().any(|e| {
            e.visible
                && !matches!(
                    e.kind.as_str(),
                    "blur"
                        | "gaussian-blur"
                        | "motion-blur"
                        | "zoom-blur"
                        | "color-controls"
                        | "shadow"
                        | "inner-shadow"
                        | "background-blur"
                        | "glass"
                        | "noise"
                        | "texture"
                )
        })
    }) {
        return false;
    }
    true
}
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn root_paint_rect(
    doc: &Document,
    id: &str,
    fonts: &Fonts,
    camera: Transform,
) -> Option<[f64; 4]> {
    subtree_bounds_observed(doc, id, camera, Some(fonts), true, true, &mut |_, _| {
        crate::render_cancellation::checkpoint().is_ok()
    })
    .filter(|b| b.iter().all(|v| v.is_finite() && v.abs() <= 16_000_000.))
}

#[derive(Clone, Default)]
pub(crate) struct PageSupportCache {
    pub(crate) revision: u64,
    pub(crate) page: String,
    pub(crate) zoom_bits: u64,
    pub(crate) quantized: bool,
    pub(crate) known: Option<bool>,
    pub(crate) root_rects: HashMap<String, [f64; 4]>,
    pub(crate) resolved: Option<Option<Vec<[f64; 4]>>>,
}

impl PageSupportCache {
    pub(crate) fn invalidate_nodes<'a>(
        &mut self,
        expected_revision: u64,
        next_revision: u64,
        ids: impl Iterator<Item = &'a String>,
        parents: &impl crate::render_index::ParentLookup,
        clear_known: bool,
    ) {
        if self.revision != expected_revision {
            return;
        }
        for id in ids {
            self.root_rects.remove(id);
            parents.for_each_ancestor(id, |ancestor| {
                self.root_rects.remove(ancestor);
            });
        }
        if clear_known {
            self.known = None;
        }
        self.resolved = None;
        self.revision = next_revision;
    }

    pub(crate) fn resolve(
        &mut self,
        doc: &Document,
        page_id: &str,
        fonts: &Fonts,
        zoom: f64,
        quantized: bool,
        revision: u64,
        path_cache: Option<&HashMap<String, SharedPaths>>,
    ) -> Option<&[[f64; 4]]> {
        let zoom_bits = zoom.to_bits();
        if self.revision != revision
            || self.page != page_id
            || self.zoom_bits != zoom_bits
            || self.quantized != quantized
        {
            self.revision = revision;
            self.page = page_id.to_owned();
            self.zoom_bits = zoom_bits;
            self.quantized = quantized;
            self.known = None;
            self.root_rects.clear();
            self.resolved = None;
        }
        if self.resolved.is_none() {
            let known = *self
                .known
                .get_or_insert_with(|| page_paint_support_known(doc));
            let computed = if !known {
                None
            } else {
                let camera = Transform([zoom, 0., 0., zoom, 0., 0.]);
                page_paint_rects_cached(
                    doc,
                    page_id,
                    fonts,
                    camera,
                    path_cache,
                    Some(&mut self.root_rects),
                )
            };
            if crate::render_cancellation::checkpoint().is_err() {
                return None;
            }
            self.resolved = Some(computed);
        }
        self.resolved.as_ref().and_then(|opt| opt.as_deref())
    }
}

fn page_paint_rects_cached(
    doc: &Document,
    page: &str,
    fonts: &Fonts,
    camera: Transform,
    path_cache: Option<&HashMap<String, SharedPaths>>,
    mut root_cache: Option<&mut HashMap<String, [f64; 4]>>,
) -> Option<Vec<[f64; 4]>> {
    let page = doc.pages.iter().find(|p| p.id == page)?;
    let mut rects = Vec::new();
    let mut pending: Vec<_> = page
        .children
        .iter()
        .rev()
        .map(|id| (id.as_str(), camera, true))
        .collect();
    let mut visited = 0usize;
    while let Some((id, matrix, top_level)) = pending.pop() {
        crate::render_cancellation::checkpoint().ok()?;
        visited += 1;
        if visited > doc.nodes.len() {
            return None;
        }
        let node = doc.nodes.get(id)?;
        if sparse_paint_container(node) && rects.len() + pending.len() + node.children.len() <= 4096
        {
            let next = matrix.concat(node.transform);
            if !next.0.iter().all(|v| v.is_finite()) {
                return None;
            }
            pending.extend(
                node.children
                    .iter()
                    .rev()
                    .map(|id| (id.as_str(), next, false)),
            );
        } else if top_level
            && let Some(cached) = root_cache
                .as_deref()
                .and_then(|cache| cache.get(id))
                .copied()
        {
            rects.push(cached);
        } else {
            let b = subtree_bounds_node_observed(
                doc,
                id,
                matrix,
                Some(fonts),
                true,
                true,
                &mut |_, _| crate::render_cancellation::checkpoint().is_ok(),
                None,
                path_cache,
            )?;
            if top_level
                && b.iter().all(|v| v.is_finite() && v.abs() <= 16_000_000.)
                && let Some(cache) = root_cache.as_deref_mut()
            {
                cache.insert(id.to_owned(), b);
            }
            rects.push(b);
        }
    }
    rects
        .iter()
        .all(|b| b.iter().all(|v| v.is_finite() && v.abs() <= 16_000_000.))
        .then_some(rects)
}

/// Complete conservative page paint support at this exact physical sampling
/// scale. No viewport culling; unknown effects decline the certificate.
/// Extra device pixels cover rounding/filter neighbours through every ancestor.
#[cfg(test)]
pub(crate) fn page_paint_rects(
    doc: &Document,
    page: &str,
    fonts: &Fonts,
    camera: Transform,
) -> Option<Vec<[f64; 4]>> {
    if !page_paint_support_known(doc) {
        return None;
    }
    page_paint_rects_cached(doc, page, fonts, camera, None, None)
}

type BoundsCache = BTreeMap<String, Option<[f64; 4]>>;
fn cached_subtree_bounds(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    id: &str,
    fonts: Option<&Fonts>,
    cache: &mut BoundsCache,
) -> Option<[f64; 4]> {
    if let Some(bounds) = cache.get(id) {
        return *bounds;
    }
    let bounds = subtree_bounds(doc, parents, id, fonts);
    cache.insert(id.to_owned(), bounds);
    bounds
}

/// True when changes inside this subtree can alter pixels across the whole
/// subtree: effects flatten descendants, and masks consume child content.
fn subtree_retemplates(node: &Node) -> bool {
    // Backdrop effects run before children; changing a child cannot change
    // the ancestor's already sampled backdrop. Foreground effects still can
    // spread child pixels across their container.
    node.effects
        .iter()
        .any(|e| e.visible && !matches!(e.kind.as_str(), "background-blur" | "glass"))
        || node.mask
        || node.boolean_operation.is_some()
}

fn world_scale(doc: &Document, parents: &BTreeMap<&str, &str>, id: &str) -> Option<f64> {
    let mut chain = Vec::new();
    let mut cursor = id;
    for _ in 0..doc.nodes.len().saturating_add(1) {
        if !doc.nodes.contains_key(cursor) {
            return None;
        }
        chain.push(cursor);
        match parents.get(cursor).copied() {
            Some(parent) if doc.nodes.contains_key(parent) => cursor = parent,
            _ => break,
        }
    }
    let mut matrix = Transform::default();
    for id in chain.into_iter().rev() {
        matrix = matrix.concat(doc.nodes[id].transform);
    }
    let scale = matrix.max_scale();
    (scale.is_finite() && scale >= 0.).then_some(scale)
}

fn intersect_corners(a: [f64; 4], b: [f64; 4]) -> Option<[f64; 4]> {
    let hit = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    if hit[0] < hit[2] && hit[1] < hit[3] && hit.iter().all(|v| v.is_finite()) {
        Some(hit)
    } else {
        None
    }
}

/// A background blur's output at a point depends only on source samples within
/// its filter support. Repaint that neighborhood of the edit, clipped to the
/// reader's output, instead of the blur's entire layer.
fn paint_local_backdrop_read(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    id: &str,
    output: [f64; 4],
    region: &mut DirtyRegion,
    fonts: Option<&Fonts>,
    cache: &mut BoundsCache,
) -> bool {
    let Some(node) = doc.nodes.get(id) else {
        return false;
    };
    // The reader's own shape did not change. A boolean, mask, or shadow on it
    // only clips or pads that same output; effect_outset carries the pad.
    // Ancestors that retemplate can still spread the changed samples.
    let Some(scale) = world_scale(doc, parents, id) else {
        return false;
    };
    let reach = node.effect_outset(scale);
    if !reach.is_finite() || reach < 0. {
        return false;
    }
    let dirty: Vec<[f64; 4]> = region.world_rects.clone();
    let mut painted = false;
    for rect in dirty {
        let expanded = [
            rect[0] - reach,
            rect[1] - reach,
            rect[0] + rect[2] + reach,
            rect[1] + rect[3] + reach,
        ];
        let Some(hit) = intersect_corners(expanded, output) else {
            continue;
        };
        add_paint_rect(region, hit);
        region.world_bounds = region.world_bounds.map(|mut bounds| {
            union_box(&mut bounds, hit);
            bounds
        });
        painted = true;
    }
    if !painted {
        return false;
    }
    let mut cursor = id;
    while let Some(parent) = parents.get(cursor).copied() {
        let Some(parent_node) = doc.nodes.get(parent) else {
            break;
        };
        if subtree_retemplates(parent_node) || doc.mask_child(parent_node).is_some() {
            let Some(bounds) = cached_subtree_bounds(doc, parents, parent, fonts, cache) else {
                return false;
            };
            add_paint_rect(region, bounds);
            region.world_bounds = region.world_bounds.map(|mut union| {
                union_box(&mut union, bounds);
                union
            });
        }
        cursor = parent;
    }
    true
}

/// A changed backdrop can change a later background-blur layer, whose output
/// can in turn be read by another blur. Ignore drawing order conservatively:
/// fixed-point propagation may over-report, but never misses a read chain.
/// The same subtree/bleed bounds enclose the capture geometry and finite
/// filter support; each candidate activates at most once. A plain background
/// blur repaints only the filter neighborhood of the edit.
fn propagate_background_reads<'a>(
    before: &'a Document,
    after: &'a Document,
    region: &mut DirtyRegion,
    fonts: Option<&Fonts>,
    ops: &[Op],
    caches: &mut [BoundsCache; 2],
    parent_maps: Option<[&BTreeMap<&'a str, &'a str>; 2]>,
    pages: Option<&std::collections::BTreeSet<&'a str>>,
) -> bool {
    if region
        .world_bounds
        .is_some_and(|b| b[0] > b[2] || b[1] > b[3])
    {
        return true;
    }
    let docs = [before, after];
    // Both sides are one revision: a second traversal would revisit every node
    // and append the same candidates, which then only ever activate in pairs.
    let same_document = std::ptr::eq(before, after);
    let revisions = if same_document {
        &docs[..1]
    } else {
        &docs[..2]
    };
    // A traversal appends one candidate per reader. One traversal keeps the
    // half of the original two-traversal budget that it used to fill.
    let candidate_budget = if same_document { 256 } else { 512 };
    // Reuse only this call's maps of these exact revisions. The separate
    // parent_index excludes page sentinels and is not interchangeable.
    let owned_parents;
    let parents = if let Some(parents) = parent_maps {
        parents
    } else {
        owned_parents = [parent_map(before), parent_map(after)];
        [&owned_parents[0], &owned_parents[1]]
    };
    let mut candidates = Vec::new();
    let edited: Vec<_> = ops.iter().flat_map(op_targets).collect();
    let mut failed = false;
    for (revision, doc) in revisions.iter().enumerate() {
        if failed {
            break;
        }
        let ok = each_page_node(doc, pages, |id, node| {
            if !node
                .backdrop_effect()
                .is_some_and(|e| e.kind == "background-blur")
            {
                return true;
            }
            let is_descendant = |edited: &str| {
                let mut cursor = Some(edited);
                while let Some(at) = cursor {
                    if at == id {
                        return true;
                    }
                    cursor = parents[revision].get(at).copied();
                }
                false
            };
            if ops.iter().flat_map(op_targets).all(is_descendant) {
                return true;
            }
            if !backdrop_reads_edited_scope(doc, parents[revision], id, &edited) {
                return true;
            }
            if candidates.len() >= candidate_budget {
                failed = true;
                return false;
            }
            let Some(read) =
                cached_subtree_bounds(doc, parents[revision], id, fonts, &mut caches[revision])
            else {
                failed = true;
                return false;
            };
            if !read.iter().all(|v| v.is_finite()) {
                failed = true;
                return false;
            }
            candidates.push((revision, id, read, false));
            true
        });
        if !ok {
            failed = true;
        }
    }
    if failed {
        return false;
    }
    loop {
        let mut expanded = false;
        for (revision, id, read, activated) in &mut candidates {
            if *activated {
                continue;
            }
            let Some(_) = region.world_bounds else {
                return false;
            };
            if region.world_rects.iter().any(|dirty| {
                dirty[0] <= read[2]
                    && dirty[0] + dirty[2] >= read[0]
                    && dirty[1] <= read[3]
                    && dirty[1] + dirty[3] >= read[1]
            }) {
                if !paint_local_backdrop_read(
                    docs[*revision],
                    parents[*revision],
                    id,
                    *read,
                    region,
                    fonts,
                    &mut caches[*revision],
                ) {
                    return false;
                }
                *activated = true;
                expanded = true;
            }
        }
        if !expanded {
            return true;
        }
    }
}

/// Validated clipped page-root translations already supply both old and new
/// output footprints. Internal masks cannot escape their unchanged root clip.
/// Propagate finite backdrop reads in the final scene: the removed root's old
/// output is already dirty, and all other read scopes retain their placement.
/// Nested Sketch mask chains repaint the owning subtree, not the page.
/// `None` means the chain is a page-root mask, an unbounded effect, or
/// geometry that cannot be certified — callers keep a full redraw.
pub(crate) fn sketch_mask_range(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
    fonts: &Fonts,
) -> Option<PatchDamage> {
    if patch.nodes.is_empty() {
        return None;
    }
    let parents_before = parent_map(before);
    let parents_after = parent_map(after);
    let edited: Vec<&str> = patch.nodes.keys().map(String::as_str).collect();
    if edited_page_has_root_mask(before, &parents_before, &edited)
        || edited_page_has_root_mask(after, &parents_after, &edited)
        || has_unbounded_backdrop_for_patch(before, patch)
        || has_unbounded_backdrop_for_patch(after, patch)
    {
        return None;
    }
    let owners_before =
        crate::sketch_masks::owners(before, &crate::render_index::Parents::new(before));
    let owners_after =
        crate::sketch_masks::owners(after, &crate::render_index::Parents::new(after));
    let mut corners = Vec::new();
    for id in &edited {
        for (doc, parents, owners) in [
            (before, &parents_before, &owners_before),
            (after, &parents_after, &owners_after),
        ] {
            let root = containing_mask_owner(parents, owners, id)?;
            if subtree_effect_unbounded(doc, root) {
                return None;
            }
            let bounds = subtree_bounds(doc, parents, root, Some(fonts))?;
            if !bounds.iter().all(|v| v.is_finite() && v.abs() <= 1e9) {
                return None;
            }
            corners.push(bounds);
        }
    }
    if corners.is_empty() {
        return None;
    }
    let mut region = DirtyRegion {
        full: false,
        reason: None,
        world_bounds: Some([
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ]),
        world_rects: Vec::new(),
        tiles: Vec::new(),
    };
    for bounds in &corners {
        add_paint_rect(&mut region, *bounds);
        union_box(region.world_bounds.as_mut()?, *bounds);
    }
    let ops: Vec<Op> = edited
        .iter()
        .map(|id| Op::SetTransform {
            id: (*id).to_string(),
            matrix: Transform::default().0,
        })
        .collect();
    if !propagate_background_reads(
        before,
        after,
        &mut region,
        Some(fonts),
        &ops,
        &mut Default::default(),
        Some([&parents_before, &parents_after]),
        None,
    ) {
        return None;
    }
    let bounds = region.world_bounds?;
    if !bounds.iter().all(|v| v.is_finite()) || bounds[0] > bounds[2] || bounds[1] > bounds[3] {
        return None;
    }
    Some(PatchDamage {
        translation_only: None,
        full: false,
        reason: None,
        bounds: Some([
            bounds[0],
            bounds[1],
            bounds[2] - bounds[0],
            bounds[3] - bounds[1],
        ]),
        rects: Some(region.world_rects),
    })
}

fn edited_page_has_root_mask(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    edited: &[&str],
) -> bool {
    edited.iter().any(|id| {
        let mut cursor = *id;
        for _ in 0..doc.nodes.len().saturating_add(2) {
            if let Some(page) = doc.pages.iter().find(|page| page.id == cursor) {
                return page.children.iter().any(|child| {
                    doc.nodes
                        .get(child)
                        .is_some_and(crate::sketch_masks::starts)
                });
            }
            match parents.get(cursor).copied() {
                Some(parent) => cursor = parent,
                None => {
                    return doc.pages.iter().any(|page| {
                        page.children.iter().any(|child| child == id)
                            && page.children.iter().any(|child| {
                                doc.nodes
                                    .get(child)
                                    .is_some_and(crate::sketch_masks::starts)
                            })
                    });
                }
            }
        }
        true
    })
}

fn containing_mask_owner<'a>(
    parents: &BTreeMap<&'a str, &'a str>,
    owners: &std::collections::HashSet<String>,
    id: &'a str,
) -> Option<&'a str> {
    if owners.contains(id) {
        return Some(id);
    }
    let mut cursor = parents.get(id).copied();
    for _ in 0..parents.len().saturating_add(1) {
        let at = cursor?;
        if owners.contains(at) {
            return Some(at);
        }
        cursor = parents.get(at).copied();
    }
    None
}

fn subtree_effect_unbounded(doc: &Document, id: &str) -> bool {
    let mut stack = vec![id];
    let mut seen = 0usize;
    while let Some(id) = stack.pop() {
        seen += 1;
        if seen > doc.nodes.len() {
            return true;
        }
        let Some(node) = doc.nodes.get(id) else {
            return true;
        };
        if node.boolean_operation.is_some() {
            return true;
        }
        if node.effects.iter().any(|effect| {
            effect.visible
                && (effect.glass.is_some()
                    || effect.texture.is_some()
                    || effect.gradient_blur.is_some()
                    || matches!(effect.kind.as_str(), "glass" | "noise" | "texture"))
        }) {
            return true;
        }
        stack.extend(node.children.iter().map(String::as_str));
    }
    false
}

pub(crate) fn clipped_root_patch_damage(
    doc: &Document,
    rects: Vec<[f64; 4]>,
    ids: Vec<String>,
    fonts: &Fonts,
    translation_only: Option<bool>,
) -> PatchDamage {
    let full = |reason| PatchDamage {
        translation_only,
        full: true,
        reason: Some(reason),
        bounds: None,
        rects: None,
    };
    if doc
        .pages
        .iter()
        .flat_map(|p| &p.children)
        .any(|id| doc.nodes[id].mask)
        || doc.nodes.values().any(|n| {
            n.backdrop_effect()
                .is_some_and(|e| e.kind != "background-blur")
        })
    {
        return full("unbounded-root-backdrop-dependency");
    }
    let mut region = DirtyRegion {
        full: false,
        reason: None,
        world_bounds: Some([
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ]),
        world_rects: Vec::new(),
        tiles: Vec::new(),
    };
    for r in rects {
        let b = [r[0], r[1], r[0] + r[2], r[1] + r[3]];
        add_paint_rect(&mut region, b);
        union_box(region.world_bounds.as_mut().unwrap(), b);
    }
    if doc.nodes.values().any(|n| n.backdrop_effect().is_some()) {
        let scoped_pages: std::collections::BTreeSet<&str> = doc
            .pages
            .iter()
            .filter(|page| {
                page.children
                    .iter()
                    .any(|root| ids.iter().any(|id| id == root))
            })
            .map(|page| page.id.as_str())
            .collect();
        let pages_ref = (!scoped_pages.is_empty()).then_some(&scoped_pages);
        let pmap = parent_map_pages(doc, pages_ref);
        let ops: Vec<_> = ids
            .into_iter()
            .map(|id| Op::SetTransform {
                id,
                matrix: Transform::default().0,
            })
            .collect();
        if !propagate_background_reads(
            doc,
            doc,
            &mut region,
            Some(fonts),
            &ops,
            &mut Default::default(),
            Some([&pmap, &pmap]),
            pages_ref,
        ) {
            return full("unbounded-background-read");
        }
    }
    let b = region.world_bounds.unwrap();
    PatchDamage {
        translation_only,
        full: false,
        reason: None,
        bounds: Some([b[0], b[1], b[2] - b[0], b[3] - b[1]]),
        rects: Some(region.world_rects),
    }
}

#[cfg(test)]
pub(crate) fn clipped_translation_damage(
    doc: &Document,
    rects: Vec<[f64; 4]>,
    ids: Vec<String>,
    fonts: &Fonts,
) -> PatchDamage {
    clipped_root_patch_damage(doc, rects, ids, fonts, Some(true))
}

/// Ops that can move siblings inside an autolayout parent.
fn relayouts_siblings(op: &Op) -> bool {
    matches!(
        op,
        Op::ApplyFacet { .. } | Op::ClearFacet { .. } | Op::Resize { .. }
    )
}

fn op_targets(op: &Op) -> Vec<&str> {
    match op {
        Op::SetName { .. } => Vec::new(), // names do not rasterize
        Op::SetVisible { id, .. }
        | Op::SetOpacity { id, .. }
        | Op::SetTransform { id, .. }
        | Op::Resize { id, .. }
        | Op::ApplyFacet { id, .. }
        | Op::ClearFacet { id, .. } => vec![id],
        Op::InsertNode { node, .. } => vec![node.id.as_str()],
        Op::RemoveNode { id } => vec![id],
        Op::ReorderChild { parent, .. } => vec![parent],
        // Same footprint as the node itself. Parent lists are not rewritten,
        // so this is not a structural reorder of siblings.
        Op::UpdateNodeContent { id, .. } => vec![id],
    }
}

/// Derive the dirty region for applying `ops` to `before`, producing `after`.
///
/// * `viewport_world` — visible page-space rectangle `[x, y, w, h]`; tiles
///   outside it are dropped because no visible pixel changes.
///
/// Correctness rules, in order:
/// 1. Every op target is dirtied in **both** revisions (old and new footprint).
/// 2. Ancestors that retemplate their subtree (visible effects, mask
///    consumption) propagate child changes across their whole subtree.
/// 3. Autolayout parents propagate size/facet changes to shifted siblings.
/// 4. Anything unbounded → `full`.
pub fn dirty_region(
    before: &Document,
    after: &Document,
    ops: &[Op],
    grid: &TileGrid,
    viewport_world: [f64; 4],
) -> DirtyRegion {
    dirty_region_with_fonts(before, after, ops, grid, viewport_world, None)
}

fn dirty_region_with_fonts(
    before: &Document,
    after: &Document,
    ops: &[Op],
    grid: &TileGrid,
    viewport_world: [f64; 4],
    fonts: Option<&Fonts>,
) -> DirtyRegion {
    let before_parents = parent_map(before);
    let after_parents = parent_map(after);
    dirty_region_prepared(
        before,
        after,
        ops,
        grid,
        viewport_world,
        fonts,
        &before_parents,
        &after_parents,
        None,
        None,
        false,
    )
}
fn is_in_component_definition(doc: &Document, parents: &BTreeMap<&str, &str>, id: &str) -> bool {
    let mut current = Some(id);
    for _ in 0..doc.nodes.len().saturating_add(1) {
        let Some(node_id) = current else {
            break;
        };
        if doc
            .nodes
            .get(node_id)
            .is_some_and(|n| n.component.is_some() || n.component_set)
        {
            return true;
        }
        current = parents.get(node_id).copied();
    }
    false
}

fn has_spatial_chain(doc: &Document, parents: &BTreeMap<&str, &str>, id: &str) -> bool {
    let mut current = Some(id);
    for _ in 0..doc.nodes.len().saturating_add(1) {
        let Some(node_id) = current else {
            break;
        };
        if doc.nodes.get(node_id).is_some_and(|n| n.spatial.is_some()) {
            return true;
        }
        current = parents.get(node_id).copied();
    }
    let mut stack = vec![id];
    let mut seen = std::collections::HashSet::new();
    while let Some(node_id) = stack.pop() {
        if !seen.insert(node_id) {
            continue;
        }
        if let Some(node) = doc.nodes.get(node_id) {
            if node.spatial.is_some() {
                return true;
            }
            for child in &node.children {
                stack.push(child.as_str());
            }
        }
    }
    false
}

fn dirty_region_prepared<'a>(
    before: &'a Document,
    after: &'a Document,
    ops: &[Op],
    grid: &TileGrid,
    viewport_world: [f64; 4],
    fonts: Option<&Fonts>,
    before_parents: &BTreeMap<&'a str, &'a str>,
    after_parents: &BTreeMap<&'a str, &'a str>,
    pages: Option<&std::collections::BTreeSet<&'a str>>,
    backdrop_write: Option<(&str, [f64; 4])>,
    // A caller's proof that neither revision has a background-blur reader. The
    // propagation would visit every node and collect nothing. It is exact for
    // the validated documents the Engine installs (each node is reachable once,
    // so the traversal's ambiguity guard cannot trip); the public entries keep it.
    no_background_blurs: bool,
) -> DirtyRegion {
    let mut region = full();
    let mut caches = [BoundsCache::new(), BoundsCache::new()];
    if let Some((id, bounds)) = backdrop_write {
        for cache in &mut caches {
            cache.insert(id.into(), Some(bounds));
        }
    }
    let mut missing = false;
    for op in ops {
        for id in op_targets(op) {
            let in_before = before.nodes.contains_key(id);
            let in_after = after.nodes.contains_key(id);
            if !in_before && !in_after {
                missing = true;
                continue;
            }
            if is_in_component_definition(before, before_parents, id)
                || is_in_component_definition(after, after_parents, id)
            {
                return DirtyRegion::everything("component-definition");
            }
            if has_spatial_chain(before, before_parents, id)
                || has_spatial_chain(after, after_parents, id)
            {
                return DirtyRegion::everything("spatial-3d");
            }
            if in_before
                && !accumulate(
                    before,
                    &before_parents,
                    id,
                    op,
                    &mut region,
                    fonts,
                    &mut caches[0],
                )
            {
                return DirtyRegion::everything("non-finite geometry in prior revision");
            }
            if in_after
                && !accumulate(
                    after,
                    &after_parents,
                    id,
                    op,
                    &mut region,
                    fonts,
                    &mut caches[1],
                )
            {
                return DirtyRegion::everything("non-finite geometry in updated revision");
            }
        }
    }
    if missing {
        return DirtyRegion::everything("op target missing from both revisions");
    }
    if !no_background_blurs
        && !propagate_background_reads(
            before,
            after,
            &mut region,
            fonts,
            ops,
            &mut caches,
            Some([before_parents, after_parents]),
            pages,
        )
    {
        return DirtyRegion::everything("unbounded background-blur dependency");
    }
    let Some(mut bounds) = region.world_bounds else {
        return DirtyRegion::everything("unbounded dirty derivation");
    };
    if bounds[0] > bounds[2] || bounds[1] > bounds[3] {
        // No visible targets at all: nothing changed on screen.
        return DirtyRegion {
            full: false,
            reason: None,
            world_bounds: Some([0.; 4]),
            world_rects: Vec::new(),
            tiles: Vec::new(),
        };
    }
    let world_bounds = [
        bounds[0],
        bounds[1],
        bounds[2] - bounds[0],
        bounds[3] - bounds[1],
    ];
    // Clip to the viewport before tiling: invisible changes produce no tiles.
    let x0 = bounds[0].max(viewport_world[0]);
    let y0 = bounds[1].max(viewport_world[1]);
    let x1 = bounds[2].min(viewport_world[0] + viewport_world[2]);
    let y1 = bounds[3].min(viewport_world[1] + viewport_world[3]);
    if x0 >= x1 || y0 >= y1 {
        return DirtyRegion {
            full: false,
            reason: None,
            world_bounds: Some(world_bounds),
            world_rects: region.world_rects.clone(),
            tiles: Vec::new(),
        };
    }
    bounds = [x0, y0, x1 - x0, y1 - y0];
    match raster_addresses(bounds, grid.zoom, grid.limit, grid.phase) {
        Ok(mut tiles) => {
            tiles.sort_unstable();
            tiles.dedup();
            DirtyRegion {
                full: false,
                reason: None,
                world_bounds: Some(world_bounds),
                world_rects: region.world_rects.clone(),
                tiles,
            }
        }
        Err(message) => DirtyRegion::everything(
            // Two failure modes share the raster_addresses error path; both
            // are budget/validation refusals, both degrade to a full repaint.
            if message.contains("budget") {
                "visible tile budget exceeded"
            } else {
                "invalid tile bounds"
            },
        ),
    }
}

fn add_paint_rect(region: &mut DirtyRegion, bounds: [f64; 4]) {
    let next = [
        bounds[0],
        bounds[1],
        bounds[2] - bounds[0],
        bounds[3] - bounds[1],
    ];
    if !region.world_rects.contains(&next) {
        region.world_rects.push(next);
    }
    if region.world_rects.len() > 256 {
        let mut union = bounds;
        for r in &region.world_rects {
            union_box(&mut union, [r[0], r[1], r[0] + r[2], r[1] + r[3]]);
        }
        region.world_rects = vec![[union[0], union[1], union[2] - union[0], union[3] - union[1]]];
    }
}

/// Union the footprint of `id` in one revision into `region`. Returns false
/// when the geometry cannot be bounded.
fn accumulate<'a>(
    doc: &'a Document,
    parents: &BTreeMap<&'a str, &'a str>,
    id: &str,
    op: &Op,
    region: &mut DirtyRegion,
    fonts: Option<&Fonts>,
    cache: &mut BoundsCache,
) -> bool {
    let Some(bounds) = cached_subtree_bounds(doc, parents, id, fonts, cache) else {
        return false;
    };
    add_paint_rect(region, bounds);
    region.world_bounds = region.world_bounds.map(|mut b| {
        union_box(&mut b, bounds);
        b
    });
    // Escalate through ancestors that retemplate their subtree: a child edit
    // inside an effect-bearing or mask-consuming container can change the
    // container's output across its whole footprint.
    let mut cursor = id;
    while let Some(parent) = parents.get(cursor) {
        // Page roots may or may not be nodes; above them there is no
        // container left that could retemplate the subtree.
        let Some(node) = doc.nodes.get(*parent) else {
            break;
        };
        if subtree_retemplates(node) || doc.mask_child(node).is_some() {
            let Some(bounds) = cached_subtree_bounds(doc, parents, parent, fonts, cache) else {
                return false;
            };
            add_paint_rect(region, bounds);
            region.world_bounds = region.world_bounds.map(|mut b| {
                union_box(&mut b, bounds);
                b
            });
        }
        cursor = parent;
    }
    // Autolayout containers shift siblings when a child resizes or changes a
    // layout facet; the whole container footprint is the honest bound.
    if relayouts_siblings(op)
        && let Some(parent) = parents.get(id)
        && doc
            .nodes
            .get(*parent)
            .is_some_and(|node| node.layout.is_some())
    {
        let Some(bounds) = cached_subtree_bounds(doc, parents, parent, fonts, cache) else {
            return false;
        };
        add_paint_rect(region, bounds);
        region.world_bounds = region.world_bounds.map(|mut b| {
            union_box(&mut b, bounds);
            b
        });
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn patch(before: &Document, after: &Document) -> crate::editing::DocumentPatch {
        crate::editing::DocumentPatch::between(before, after).unwrap()
    }

    #[test]
    fn sketch_backdrop_endpoint_motion_dirties_output_but_keeps_downstream_reads() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.get_mut("a").unwrap().effects = vec![serde_json::from_value(json!({
            "kind": "background-blur", "radius": 14., "color": "#000000", "sketchBackdrop": true,
            "gradientBlur": {"start": [0., 0.], "end": [60., 0.], "startCount": 1., "endCount": 1., "smooth": false,
                "sketch": {"shape": "linear", "ellipse": 0., "stops": [{"offset": 0., "strength": 0.3}, {"offset": 1., "strength": 1.}]}}
        })).unwrap()];
        let move_endpoint = |document: &Document| {
            let mut next = document.clone();
            next.nodes.get_mut("a").unwrap().effects[0]
                .gradient_blur
                .as_mut()
                .unwrap()
                .end = [55., 12.];
            next
        };
        let fonts = Fonts::new();
        let next = move_endpoint(&before);
        let damage = resolved_material_damage(&before, &patch(&before, &next), &fonts);
        assert_eq!(damage.bounds, Some([22., 22., 64., 44.]));
        add_background_blur(&mut before, "reader", 88., 80.);
        let next = move_endpoint(&before);
        let expanded = resolved_material_damage(&before, &patch(&before, &next), &fonts);
        let source_right = damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2];
        let expanded_right = expanded.bounds.expect("downstream blur stays bounded")[0]
            + expanded.bounds.unwrap()[2];
        assert!(
            expanded_right > source_right + 4.,
            "a later blur that samples the edit is repainted, source {source_right} expanded {expanded_right}"
        );
    }

    #[test]
    fn managed_source_metadata_is_local_but_resource_and_raster_changes_are_full() {
        let mut before = document(json!(["a", "b"]));
        before.color_management = Some(Default::default());
        before.design_system = Some(
            serde_json::from_value(json!({
                "sketchContainers": {"nodeMetadata": {"a": {"source": "preserved"}}}
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let local = patch_damage(&before, &after, &patch(&before, &after));
        assert!(
            !local.full,
            "unchanged color and source metadata do not propagate a translation"
        );
        assert!(local.bounds.unwrap()[2] < 100.);

        let mut renamed = before.clone();
        renamed.name = "renamed".into();
        let clean = patch_damage(&before, &renamed, &patch(&before, &renamed));
        assert!(!clean.full);
        assert!(clean.bounds.is_none());
        for field in [
            "fonts",
            "colorManagement",
            "designSystem",
            "pages",
            "rasterProfile",
        ] {
            let mut changed = patch(&before, &after);
            changed.fields.insert(field.into(), json!(null));
            assert!(patch_damage(&before, &after, &changed).full, "{field}");
        }
        let mut styled = after.clone();
        styled
            .nodes
            .get_mut("b")
            .unwrap()
            .style_refs
            .insert("fill".into(), "shared".into());
        // A reference on an *unedited* node cannot propagate this edit: the
        // shared style itself lives in the design system, whose diff already
        // takes the full path above.
        let referenced = patch_damage(&before, &styled, &patch(&before, &styled));
        assert!(
            !referenced.full,
            "an unedited node's style reference does not globalize a local edit"
        );
    }

    #[test]
    fn autolayout_elsewhere_does_not_globalize_a_local_edit() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.insert(
            "stack".into(),
            serde_json::from_value(json!({
                "id":"stack","kind":"frame","width":200.,"height":300.,
                "transform":[1.,0.,0.,1.,500.,20.],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["s1","s2"]
            }))
            .unwrap(),
        );
        before.nodes.insert(
            "s1".into(),
            serde_json::from_value(json!({
                "id":"s1","kind":"rectangle","width":40.,"height":40.,
                "transform":[1.,0.,0.,1.,0.,0.],
                "fills":[{"kind":"solid","color":"#8844cc"}]
            }))
            .unwrap(),
        );
        before.nodes.insert(
            "s2".into(),
            serde_json::from_value(json!({
                "id":"s2","kind":"rectangle","width":40.,"height":40.,
                "transform":[1.,0.,0.,1.,0.,0.],
                "fills":[{"kind":"solid","color":"#44cc88"}]
            }))
            .unwrap(),
        );
        before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
            mode: crate::layout::Flow::Vertical,
            ..Default::default()
        }));
        before.pages[0].children.push("stack".into());
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(
            !damage.full,
            "an auto-layout frame outside the edited subtree cannot move its pixels"
        );
        assert!(damage.bounds.unwrap()[2] < 100.);
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn damage_index_ignores_cold_asset_pages() {
        let mut before = document(json!(["a", "b"]));
        let mut cold = Vec::new();
        for index in 0..200 {
            let id = format!("asset{index}");
            cold.push(id.clone());
            before.nodes.insert(
                id.clone(),
                serde_json::from_value(json!({
                    "id": id, "kind": "rectangle", "width": 8., "height": 8.,
                    "fills": [{"kind": "solid", "color": "#cccccc"}]
                }))
                .unwrap(),
            );
        }
        before.pages.push(crate::scene::Page {
            guides: Vec::new(),
            variable_modes: Default::default(),
            id: "assets".into(),
            name: "assets".into(),
            children: cold,
            background: "#ffffff".into(),
        });
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().fills[0].color = "#112233".into();
        INDEXED_NODES.with(|count| count.set(0));
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        let indexed = INDEXED_NODES.with(|count| count.get());
        assert!(!damage.full, "{}", damage.reason.unwrap_or("local"));
        assert!(indexed < 40, "cold asset pages were indexed: {indexed}");
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn geometry_edit_inside_autolayout_frame_stays_full() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.insert(
            "stack".into(),
            serde_json::from_value(json!({
                "id":"stack","kind":"frame","width":200.,"height":300.,
                "transform":[1.,0.,0.,1.,20.,20.],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["s1"]
            }))
            .unwrap(),
        );
        before.nodes.insert(
            "s1".into(),
            serde_json::from_value(json!({
                "id":"s1","kind":"rectangle","width":40.,"height":40.,
                "transform":[1.,0.,0.,1.,0.,0.],
                "fills":[{"kind":"solid","color":"#8844cc"}]
            }))
            .unwrap(),
        );
        before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
            mode: crate::layout::Flow::Vertical,
            ..Default::default()
        }));
        before.pages[0].children.push("stack".into());
        // Resizing a child reflows the stack's siblings and possibly the
        // frame itself: bounded subtree damage cannot express that.
        let mut after = before.clone();
        after.nodes.get_mut("s1").unwrap().height = 120.;
        assert!(patch_damage(&before, &after, &patch(&before, &after)).full);
    }

    #[test]
    fn paint_edit_outside_layout_chains_is_bounded_even_with_layout_in_the_document() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.insert(
            "stack".into(),
            serde_json::from_value(json!({
                "id":"stack","kind":"frame","width":200.,"height":300.,
                "transform":[1.,0.,0.,1.,600.,20.],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["s1"]
            }))
            .unwrap(),
        );
        before.nodes.insert(
            "s1".into(),
            serde_json::from_value(json!({
                "id":"s1","kind":"rectangle","width":40.,"height":40.,
                "transform":[1.,0.,0.,1.,0.,0.],
                "fills":[{"kind":"solid","color":"#8844cc"}]
            }))
            .unwrap(),
        );
        before.nodes.get_mut("stack").unwrap().layout = Some(Box::new(crate::layout::Layout {
            mode: crate::layout::Flow::Vertical,
            ..Default::default()
        }));
        before.pages[0].children.push("stack".into());
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().fills[0].color = "#cc4488".into();
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(
            !damage.full,
            "a repaint outside every layout chain stays local even though the document contains an auto-layout frame"
        );
        let bounds = damage.bounds.unwrap();
        assert!(
            bounds[0] < 30. && bounds[0] + bounds[2] > 80.,
            "damage hugs the repainted rectangle: {bounds:?}"
        );
        assert_changed_pixels_inside(&before, &after, damage, None);
        // The same paint change on the child INSIDE the stack keeps the full
        // path: the solver positions children, so authored subtree bounds
        // cannot certify rendered pixels under a layout ancestor.
        let mut inside = before.clone();
        inside.nodes.get_mut("s1").unwrap().fills[0].color = "#cc4488".into();
        assert!(patch_damage(&before, &inside, &patch(&before, &inside)).full);
    }

    #[test]
    fn component_definition_edits_are_full_but_instance_edits_stay_local() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.get_mut("a").unwrap().component = Some(
            serde_json::from_value(json!({
                "variants": {}, "properties": {}
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        assert!(
            patch_damage(&before, &after, &patch(&before, &after)).full,
            "every instance mirrors a component definition edit"
        );
        let mut instance_doc = document(json!(["a", "b"]));
        instance_doc.nodes.insert(
            "main".into(),
            serde_json::from_value(json!({
                "id":"main","kind":"frame","width":60.,"height":40.,
                "transform":[1.,0.,0.,1.,24.,500.],
                "fills":[{"kind":"solid","color":"#4477dd"}],
                "component":{"variants":{},"properties":{}}
            }))
            .unwrap(),
        );
        instance_doc.pages[0].children.push("main".into());
        instance_doc.nodes.get_mut("b").unwrap().instance = Some(
            serde_json::from_value(json!({
                "componentId": "main", "overrides": {}, "propertyValues": {}
            }))
            .unwrap(),
        );
        // Component resolution mirrors the definition into the instance, so
        // the instance's own authored fills do not rasterize; a plain-node
        // edit in the same document must stay bounded regardless.
        let mut instance_after = instance_doc.clone();
        instance_after.nodes.get_mut("a").unwrap().fills[0].color = "#112233".into();
        let damage = patch_damage(
            &instance_doc,
            &instance_after,
            &patch(&instance_doc, &instance_after),
        );
        assert!(
            !damage.full,
            "instances elsewhere in the document do not globalize a plain edit"
        );
        assert_changed_pixels_inside(&instance_doc, &instance_after, damage, None);
    }

    #[test]
    fn connector_attached_to_an_edited_subtree_is_full() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.insert(
            "wire".into(),
            serde_json::from_value(json!({
                "id":"wire","kind":"rectangle","width":60.,"height":4.,
                "transform":[1.,0.,0.,1.,200.,200.],
                "fills":[],"strokes":[{"width":2.,"paint":{"kind":"solid","color":"#333333"},"visible":true,"aligned":"center"}],
                "connector":{"from":{"point":{"x":10.,"y":10.},"nodeId":"a"},
                              "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},
                              "style":"straight"}
            }))
            .unwrap(),
        );
        before.pages[0].children.push("wire".into());
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        assert!(
            patch_damage(&before, &after, &patch(&before, &after)).full,
            "moving an attached endpoint reroutes the connector outside the subtree"
        );
        // The same document with the wire attached only to untouched nodes
        // keeps the local proof.
        let mut detached = before.clone();
        let connector = detached.nodes.get_mut("wire").unwrap();
        connector.connector = Some(
            serde_json::from_value(json!({
                "from":{"point":{"x":10.,"y":10.},"nodeId":"b"},
                "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},
                "style":"straight"
            }))
            .unwrap(),
        );
        let mut detached_after = detached.clone();
        detached_after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(
            &detached,
            &detached_after,
            &patch(&detached, &detached_after),
        );
        assert!(!damage.full);
        assert!(damage.bounds.unwrap()[2] < 100.);
    }

    #[test]
    fn curve_geometry_outside_selection_box_is_included_in_local_damage() {
        let mut before = document(json!(["a", "b"]));
        before.schema_version = 5;
        let node = before.nodes.get_mut("a").unwrap();
        node.kind = "vector".into();
        node.width = 1.;
        node.height = 1.;
        node.network = Some(
            serde_json::from_value(json!({
                "vertices": [{"id":"v0","x":80.,"y":0.},{"id":"v1","x":120.,"y":0.},
                    {"id":"v2","x":100.,"y":30.}],
                "edges": [{"id":"e0","from":"v0","to":"v1"},
                    {"id":"e1","from":"v1","to":"v2"},{"id":"e2","from":"v2","to":"v0"}]
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        let b = damage.bounds.unwrap();
        assert!(
            b[0] + b[2] >= 168.,
            "actual path extent plus new transform: {b:?}"
        );
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn actual_loaded_font_bounds_cover_unwrapped_glyphs_and_changed_pixels() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&bytes).unwrap();
        let mut before = document(json!(["a", "b"]));
        before.schema_version = 5;
        before.color_management = Some(Default::default());
        let node = before.nodes.get_mut("a").unwrap();
        node.kind = "text".into();
        node.text = "MMMMMM".into();
        node.font_size = 24.;
        node.width = 1.;
        node.height = 1.;
        node.text_style = Some(serde_json::from_value(json!({"wrap":false})).unwrap());
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let patch = patch(&before, &after);
        assert!(
            patch_damage(&before, &after, &patch).full,
            "missing actual font cannot certify logical text bounds"
        );
        let damage = patch_damage_with_fonts(&before, &after, &patch, &fonts);
        assert!(!damage.full);
        assert!(
            damage.bounds.unwrap()[2] > 100.,
            "glyphs overflow their 1-unit selection box"
        );
        assert_changed_pixels_inside(&before, &after, damage, Some(&bytes));
    }

    fn add_background_blur(doc: &mut Document, id: &str, x: f64, width: f64) {
        doc.schema_version = 5;
        doc.nodes.insert(
            id.into(),
            serde_json::from_value(json!({
                "id":id,"kind":"rectangle","width":width,"height":60.,
                "transform":[1.,0.,0.,1.,x,20.],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.2}],
                "effects":[{"kind":"background-blur","radius":8.,"color":"#000000"}]
            }))
            .unwrap(),
        );
        doc.pages[0].children.push(id.into());
    }

    #[test]
    fn analytic_display_uses_resolved_footprints_and_declines_unknown_readers() {
        let mut doc = document(json!(["a"]));
        doc.nodes.get_mut("a").unwrap().kind = "vector".into();
        add_background_blur(&mut doc, "near", 50., 80.);
        add_background_blur(&mut doc, "far", 110., 80.);
        add_background_blur(&mut doc, "earlier", 40., 80.);
        doc.pages[0].children.rotate_right(1);
        for id in ["earlier", "near", "far"] {
            doc.nodes.get_mut(id).unwrap().effects[0].sketch_backdrop = true;
        }
        let parents = crate::render_index::Parents::new(&doc);
        let moved = Transform([1., 0., 0., 1., 40., 56.]);
        let fonts = Fonts::new();
        let damage = analytic_display_damage(&doc, &parents, "a", moved, 1., &fonts).unwrap();
        assert_eq!(damage.direct, [[22., 22., 64., 44.], [38., 54., 64., 44.]]);
        assert_eq!(
            damage
                .reads
                .iter()
                .map(|read| read.bounds[0])
                .collect::<Vec<_>>(),
            [48., 108.]
        );
        doc.nodes.get_mut("far").unwrap().effects[0].sketch_backdrop = false;
        assert!(analytic_display_damage(&doc, &parents, "a", moved, 1., &fonts).is_none());
    }

    #[test]
    fn last_stroke_does_not_repaint_an_earlier_blur_but_mixed_edits_do() {
        let mut before = document(json!(["a", "b"]));
        let layer = before.nodes.get_mut("a").unwrap();
        layer.width = 440.;
        layer.height = 220.;
        layer.effects = vec![
            serde_json::from_value(json!({
                "kind":"background-blur","radius":24.,"visible":true,"color":"#000000"
            }))
            .unwrap(),
        ];
        let mut after = before.clone();
        after.nodes.insert(
            "ink".into(),
            serde_json::from_value(json!({
                "id":"ink","kind":"vector","width":24.,"height":20.,
                "transform":[1.,0.,0.,1.,200.,100.],
                "network":{"vertices":[{"id":"s","x":0.,"y":0.},{"id":"e","x":24.,"y":20.}],
                    "edges":[{"id":"edge","from":"s","to":"e"}]},
                "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,
                    "cap":"round","align":"center","join":"round"}]
            }))
            .unwrap(),
        );
        after.pages[0].children.push("ink".into());
        for (old, new) in [(&before, &after), (&after, &before)] {
            let delta = patch(old, new);
            assert!(isolated_page_stroke(old, new, &delta));
            let damage = patch_damage(old, new, &delta);
            assert!(!damage.full);
            let [x, y, w, h] = damage.bounds.unwrap();
            assert!(x <= 200. && y <= 100. && x + w >= 224. && y + h >= 120.);
            assert!(w < 100. && h < 100., "{damage:?}");
        }
        // A stroke below the reader is not the same paint-order proof.
        after.pages[0].children.rotate_right(1);
        let delta = patch(&before, &after);
        assert!(!isolated_page_stroke(&before, &after, &delta));
        let damage = patch_damage(&before, &after, &delta);
        assert!(damage.full || damage.bounds.unwrap()[2] >= 100.);
        after.pages[0].children.rotate_left(1);
        after.nodes.get_mut("b").unwrap().opacity = 0.25;
        let delta = patch(&before, &after);
        assert!(!isolated_page_stroke(&before, &after, &delta));
        let damage = patch_damage(&before, &after, &delta);
        assert!(damage.full || damage.bounds.unwrap()[2] >= 200.);
    }

    #[test]
    fn artboard_stroke_append_and_undo_keep_the_same_local_paint_footprint() {
        let mut before = document(json!(["board"]));
        before.nodes.insert(
            "board".into(),
            serde_json::from_value(json!({
                "id":"board","kind":"frame","width":1600.,"height":900.,"clip":true,
                "fills":[{"kind":"solid","color":"#ffffff"}],"children":["a","b"],
                "transform":[1.,0.,0.,1.,40.,60.]
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.insert(
            "ink".into(),
            serde_json::from_value(json!({
                "id":"ink","kind":"vector","width":24.,"height":20.,
                "transform":[1.,0.,0.,1.,200.,100.],
                "network":{"vertices":[{"id":"s","x":0.,"y":0.},{"id":"e","x":24.,"y":20.}],
                    "edges":[{"id":"edge","from":"s","to":"e"}]},
                "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,
                    "cap":"round","align":"center","join":"round"}]
            }))
            .unwrap(),
        );
        after
            .nodes
            .get_mut("board")
            .unwrap()
            .children
            .push("ink".into());
        let mut prior = None;
        for (a, b) in [(&before, &after), (&after, &before)] {
            let delta = patch(a, b);
            assert_eq!(stroke_list_only_frame(a, b, &delta), Some("board"));
            let damage = patch_damage(a, b, &delta);
            assert!(!damage.full);
            let [x, y, w, h] = damage.bounds.unwrap();
            assert!(x <= 240. && y <= 160. && x + w >= 264. && y + h >= 180.);
            assert!(w < 200. && h < 200.);
            if let Some(old) = prior {
                assert_eq!(damage.bounds, old);
            }
            prior = Some(damage.bounds);
        }
        // Any simultaneous change to the board, or an existing mask chain,
        // must retain the ordinary structural invalidation.
        for variant in 0..5 {
            let mut a = before.clone();
            let mut b = after.clone();
            match variant {
                0 => b.nodes.get_mut("board").unwrap().width += 10.,
                1 => b.nodes.get_mut("board").unwrap().children.swap(0, 2),
                2 => {
                    for doc in [&mut a, &mut b] {
                        doc.nodes.get_mut("a").unwrap().mask = true;
                    }
                }
                3 => {
                    for doc in [&mut a, &mut b] {
                        doc.nodes.get_mut("board").unwrap().clip = false;
                    }
                }
                _ => {
                    for doc in [&mut a, &mut b] {
                        doc.nodes.get_mut("board").unwrap().opacity = 0.5;
                    }
                }
            }
            let delta = patch(&a, &b);
            assert!(stroke_list_only_frame(&a, &b, &delta).is_none());
            let damage = patch_damage(&a, &b, &delta);
            assert!(damage.full || damage.bounds.is_some_and(|r| r[2] >= 1600.));
        }
    }

    #[test]
    fn curved_stroke_uses_its_expanded_outline_at_native_density() {
        let mut doc = document(json!(["a"]));
        doc.nodes.insert("a".into(), serde_json::from_value(json!({
            "id":"a","kind":"vector","width":24,"height":20,
            "network":{"vertices":[
                {"id":"start","x":0.,"y":20.},{"id":"end","x":24.,"y":0.}],
                "edges":[{"id":"segment","from":"start","to":"end","c1":{"x":2.,"y":-3.},"c2":{"x":20.,"y":26.}}]},
            "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4.,"align":"center",
                "cap":"butt","join":"miter","miterLimit":10.}]
        })).unwrap());
        let parents = crate::render_index::Parents::new(&doc);
        let next = Transform([1., 0., 0., 1., 60., 32.]);
        let [old, moved] =
            outlined_stroke_translation_bounds(&doc, &parents, "a", next, 0.85).unwrap();
        let old = bounds_rect(old);
        let moved = bounds_rect(moved);
        assert!(old[2] > 24. && old[2] < 40.);
        assert!((moved[0] - old[0] - 60.).abs() < 1e-9);
        assert!((moved[1] - old[1] - 32.).abs() < 1e-9);
    }

    #[test]
    fn wide_background_blur_repaints_only_the_moved_leaf_neighborhood() {
        let mut before = document(json!(["a", "b"]));
        add_background_blur(&mut before, "lens", 20., 400.);
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 12.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        let bounds = damage.bounds.expect("finite damage");
        // The lens runs from x=20 to x=420 before its filter pad. Only the leaf's side is dirty.
        assert!(
            bounds[0] + bounds[2] < 220.,
            "far blur samples stay cached, got {bounds:?}"
        );
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn distant_background_blur_does_not_make_a_local_edit_global() {
        let mut before = document(json!(["a", "b"]));
        before.color_management = Some(Default::default());
        add_background_blur(&mut before, "lens", 400., 80.);
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        assert!(
            damage.bounds.unwrap()[2] < 100.,
            "unread pixels remain outside damage"
        );
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn isolated_board_backdrops_do_not_read_external_damage_but_pass_through_does() {
        let mut ends = [0., 0.];
        for (index, passthrough) in [false, true].into_iter().enumerate() {
            let mut before = document(json!(["a", "b"]));
            before.color_management = Some(Default::default());
            add_background_blur(&mut before, "lens", 90., 80.);
            before.pages[0].children.retain(|id| id != "lens");
            before.pages[0].children.push("board".into());
            before.nodes.insert(
                "board".into(),
                serde_json::from_value(json!({
                    "id":"board","kind":"frame","width":240,"height":100,
                    "blend":if passthrough {"pass-through"} else {"normal"},
                    "opacity":0.8,"children":["lens"]
                }))
                .unwrap(),
            );
            let mut after = before.clone();
            after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
            let damage = patch_damage(&before, &after, &patch(&before, &after));
            assert!(!damage.full);
            ends[index] = damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2];
            assert_changed_pixels_inside(&before, &after, damage, None);
        }
        assert!(
            ends[1] > ends[0] + 8.,
            "a pass-through blur reads the edit and an isolated blur does not: {ends:?}"
        );
    }

    #[test]
    fn internal_edits_still_propagate_to_internal_background_reads() {
        let mut before = document(json!(["a"]));
        before.color_management = Some(Default::default());
        add_background_blur(&mut before, "lens", 90., 80.);
        before.pages[0].children = vec!["board".into(), "b".into()];
        before.nodes.insert(
            "board".into(),
            serde_json::from_value(json!({
                "id":"board","kind":"frame","width":240,"height":100,"children":["a","lens"]
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        let leaf_right = after.nodes["a"].transform.0[4] + after.nodes["a"].width;
        assert!(damage.bounds.unwrap()[0] + damage.bounds.unwrap()[2] > leaf_right + 4.);
        assert_changed_pixels_inside(&before, &after, damage, None);
    }

    #[test]
    fn child_edits_do_not_invalidate_the_ancestors_prior_backdrop_pass() {
        let mut before = document(json!(["b", "board"]));
        before.schema_version = 5;
        before.color_management = Some(Default::default());
        before.nodes.insert(
            "board".into(),
            serde_json::from_value(json!({
                "id":"board","kind":"frame","width":200,"height":90,"children":["a"],
                "effects":[{"kind":"background-blur","radius":8,"color":"#000000"}]
            }))
            .unwrap(),
        );
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        assert!(damage.bounds.unwrap()[2] < 100.);
        assert_changed_pixels_inside(&before, &after, damage, None);
        let mut external = before.clone();
        external.nodes.get_mut("b").unwrap().transform.0[4] = 50.;
        external.nodes.get_mut("b").unwrap().transform.0[5] = 20.;
        let damage = patch_damage(&before, &external, &patch(&before, &external));
        assert!(damage.bounds.unwrap()[2] > 200.);
        assert_changed_pixels_inside(&before, &external, damage, None);
    }

    #[test]
    fn separated_old_and_new_footprints_do_not_dirty_a_blur_in_the_gap() {
        let mut before = document(json!(["a", "b"]));
        add_background_blur(&mut before, "gap", 500., 80.);
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] = 1200.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        let rects = damage.rects.unwrap();
        assert_eq!(rects.len(), 2);
        assert!(!rects.iter().any(|r| r[0] <= 550. && r[0] + r[2] >= 550.));
    }

    #[test]
    fn overlapping_background_reads_propagate_through_the_entire_blur_chain() {
        let mut before = document(json!(["a", "b"]));
        before.color_management = Some(Default::default());
        add_background_blur(&mut before, "lens-a", 90., 80.);
        add_background_blur(&mut before, "lens-b", 164., 70.);
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!damage.full);
        let changed_right = assert_changed_pixels_inside(&before, &after, damage, None);
        assert!(
            changed_right > after.nodes["a"].transform.0[4] + after.nodes["a"].width + 2.,
            "the real backdrop must change pixels beyond the source's own damage footprint"
        );
    }

    #[test]
    fn glass_sampling_still_revokes_local_proofs() {
        let mut before = document(json!(["a", "b"]));
        add_background_blur(&mut before, "lens", 400., 80.);
        let effect = &mut before.nodes.get_mut("lens").unwrap().effects[0];
        effect.kind = "glass".into();
        effect.amount = 2.;
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        assert!(patch_damage(&before, &after, &patch(&before, &after)).full);
    }

    #[test]
    fn animation_presence_does_not_globalize_a_local_edit() {
        let mut before = document(json!(["a", "b"]));
        before.animations = vec![serde_json::from_value(json!({
            "id": "clip-1", "name": "slide", "pageId": "p", "durationMs": 600.,
            "tracks": [{"nodeId": "b", "keyframes": [
                {"timeMs": 0., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,0.,0.],
                    "width": 40., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                    "smoothing": 0., "fills": [], "strokes": [], "effects": []}},
                {"timeMs": 600., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,100.,0.],
                    "width": 40., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                    "smoothing": 0., "fills": [], "strokes": [], "effects": []}}
            ]}]
        }))
        .unwrap()];
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(
            !damage.full,
            "unchanged animation clips do not globalize an unrelated edit"
        );
        assert!(damage.bounds.unwrap()[2] < 100.);
    }

    #[test]
    fn animation_changes_are_full() {
        let mut before = document(json!(["a", "b"]));
        before.animations =
            vec![serde_json::from_value(json!({
            "id": "clip-1", "name": "slide", "pageId": "p", "durationMs": 600.,
            "tracks": [{"nodeId": "a", "keyframes": [
                {"timeMs": 0., "value": {"kind": "transform", "transform": [1.,0.,0.,1.,0.,0.],
                    "width": 60., "height": 40., "opacity": 1., "radii": [0.,0.,0.,0.],
                    "smoothing": 0., "fills": [], "strokes": [], "effects": []}}
            ]}]
        }))
        .unwrap()];
        let mut added = before.clone();
        added.animations.push(
            serde_json::from_value(json!({
                "id": "clip-2", "name": "fade", "pageId": "p", "durationMs": 300.,
                "tracks": []
            }))
            .unwrap(),
        );
        let damage = patch_damage(&before, &added, &patch(&before, &added));
        assert!(damage.full, "adding a clip repaints everywhere");
        assert_eq!(damage.reason, Some("doc-level:animations-changed"));
        let removed = patch_damage(&added, &before, &patch(&added, &before));
        assert!(removed.full, "removing a clip repaints everywhere");
        assert_eq!(removed.reason, Some("doc-level:animations-changed"));
        let mut retimed = before.clone();
        retimed.animations[0].duration_ms = 900.;
        assert!(
            patch_damage(&before, &retimed, &patch(&before, &retimed)).full,
            "editing a clip repaints everywhere"
        );
    }

    fn assert_changed_pixels_inside(
        before: &Document,
        after: &Document,
        damage: PatchDamage,
        font: Option<&[u8]>,
    ) -> f64 {
        let mut engine = crate::renderer::Engine::new();
        if let Some(font) = font {
            engine.load_font(font).unwrap();
        }
        let options = serde_json::from_value(json!({"pageId":"p","width":224,"height":96,
            "view":{"x":0.,"y":0.,"zoom":1.},"rasterProfile":"analytic"}))
        .unwrap();
        engine
            .load_document(&serde_json::to_string(before).unwrap())
            .unwrap();
        let a = engine.render(&options).unwrap();
        engine
            .load_document(&serde_json::to_string(after).unwrap())
            .unwrap();
        let b = engine.render(&options).unwrap();
        let bounds = damage.bounds.unwrap();
        let mut changed = 0;
        let mut changed_right = f64::NEG_INFINITY;
        for (i, (a, b)) in a.chunks_exact(4).zip(b.chunks_exact(4)).enumerate() {
            if a != b {
                changed += 1;
                let x = (i % 224) as f64;
                let y = (i / 224) as f64;
                changed_right = changed_right.max(x);
                assert!(
                    x >= bounds[0]
                        && x < bounds[0] + bounds[2]
                        && y >= bounds[1]
                        && y < bounds[1] + bounds[3],
                    "changed pixel ({x},{y}) escaped damage {bounds:?}"
                );
                if let Some(rects) = &damage.rects {
                    assert!(
                        rects
                            .iter()
                            .any(|r| x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3]),
                        "changed pixel ({x},{y}) escaped the rectangle certificate"
                    );
                }
            }
        }
        assert!(changed > 0, "the oracle must cover actual changed pixels");
        changed_right
    }

    #[test]
    fn nested_damage_uses_ancestor_world_transform_and_complex_scenes_revoke_proofs() {
        let mut before = document(json!(["a"]));
        before.nodes.get_mut("a").unwrap().children = vec!["b".into()];
        before.nodes.get_mut("a").unwrap().kind = "frame".into();
        before.nodes.get_mut("a").unwrap().transform = Transform([1.5, 0.25, 0.1, 2., 800., 600.]);
        let mut after = before.clone();
        after.nodes.get_mut("b").unwrap().transform.0[4] += 20.;
        let patch = crate::editing::DocumentPatch {
            nodes: BTreeMap::from([("b".into(), Some(after.nodes["b"].clone()))]),
            fields: BTreeMap::new(),
        };
        let d = patch_damage(&before, &after, &patch);
        assert!(!d.full);
        let bounds = d.bounds.unwrap();
        for doc in [&before, &after] {
            let m = doc.nodes["a"].transform.concat(doc.nodes["b"].transform);
            for p in [
                crate::math::Point::new(0., 0.),
                crate::math::Point::new(40., 40.),
            ] {
                let p = m.point(p);
                assert!(
                    bounds[0] <= p.x
                        && bounds[1] <= p.y
                        && bounds[0] + bounds[2] >= p.x
                        && bounds[1] + bounds[3] >= p.y
                );
            }
        }
        after.nodes.get_mut("b").unwrap().kind = "text".into();
        // Rich leaves (text, vector networks, visible effects) dirty only
        // their own subtree bounds plus bleed; they no longer force full.
        let rich = patch_damage(&before, &after, &patch);
        assert!(!rich.full);
        assert!(rich.bounds.is_some_and(|b| b[2] > 0. && b[3] > 0.));
        after = before.clone();
        after.nodes.get_mut("a").unwrap().mask = true;
        assert!(patch_damage(&before, &after, &patch).full);
    }

    fn document(children: serde_json::Value) -> Document {
        let nodes = json!({
            "a": {"id": "a", "kind": "rectangle", "width": 60., "height": 40.,
                "transform": [1., 0., 0., 1., 24., 24.],
                "fills": [{"kind": "solid", "color": "#4477dd"}]},
            "b": {"id": "b", "kind": "rectangle", "width": 40., "height": 40.,
                "transform": [1., 0., 0., 1., 400., 300.],
                "fills": [{"kind": "solid", "color": "#dd7744"}]}
        });
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "d", "name": "dirty", "nodes": nodes,
            "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        }))
        .unwrap()
    }

    fn grid() -> TileGrid {
        TileGrid::new(1., [0., 0.], 4096)
    }

    const VIEWPORT: [f64; 4] = [0., 0., 1920., 1080.];

    #[test]
    fn rename_only_is_clean() {
        let before = document(json!(["a"]));
        let after = before.clone();
        let region = dirty_region(
            &before,
            &after,
            &[Op::SetName {
                id: "a".into(),
                name: "x".into(),
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(!region.full);
        assert!(region.tiles.is_empty());
    }

    #[test]
    fn moving_a_node_dirties_old_and_new_footprints() {
        let before = document(json!(["a", "b"]));
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] = 600.;
        let region = dirty_region(
            &before,
            &after,
            &[Op::SetTransform {
                id: "a".into(),
                matrix: [1., 0., 0., 1., 600., 24.],
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(!region.full);
        // Node a: 60x40 at x=24 -> tile 0; at x=600 -> tile 1 on a 512 grid.
        // The union must cover both the old and the new position.
        let xs: std::collections::BTreeSet<i32> = region.tiles.iter().map(|t| t[0]).collect();
        assert!(xs.contains(&0), "old footprint covered: {xs:?}");
        assert!(xs.contains(&1), "new footprint covered: {xs:?}");
    }

    #[test]
    fn shadow_bleed_expands_the_dirty_bounds() {
        let before = document(json!(["a", "b"]));
        let mut after = before.clone();
        let node = after.nodes.get_mut("a").unwrap();
        node.effects = vec![serde_json::from_value(json!({
            "kind": "shadow", "radius": 30., "x": 12., "y": 8., "color": "#000000", "opacity": 0.5
        }))
        .unwrap()];
        let plain = dirty_region(
            &before,
            &after,
            &[Op::SetOpacity {
                id: "a".into(),
                opacity: 1.,
            }],
            &grid(),
            VIEWPORT,
        );
        // Dirty bounds must exceed the raw 60x40 box by the shadow bleed.
        let bounds = plain.world_bounds.unwrap();
        assert!(bounds[2] > 60. + 30., "bleed included: {bounds:?}");
        assert!(bounds[3] > 40. + 30., "bleed included: {bounds:?}");
    }

    #[test]
    fn child_edit_inside_effect_group_dirties_whole_group() {
        let mut doc = document(json!(["g"]));
        let mut group: Node = serde_json::from_value(json!({
            "id": "g", "kind": "group", "width": 800., "height": 600.,
            "transform": [1., 0., 0., 1., 100., 100.], "children": ["c"],
            "effects": [{"kind": "blur", "radius": 8., "color": "#000000", "opacity": 0.5}]
        }))
        .unwrap();
        group.children = vec!["c".into()];
        doc.nodes.insert(
            "c".into(),
            serde_json::from_value(json!({
                "id": "c", "kind": "rectangle", "width": 30., "height": 30.,
                "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            }))
            .unwrap(),
        );
        doc.nodes.insert("g".into(), group);
        let after = doc.clone();
        let region = dirty_region(
            &doc,
            &after,
            &[Op::SetOpacity {
                id: "c".into(),
                opacity: 0.5,
            }],
            &grid(),
            VIEWPORT,
        );
        let bounds = region.world_bounds.unwrap();
        assert!(
            bounds[2] >= 800.,
            "group escalation covers the group footprint: {bounds:?}"
        );
    }

    // Geometry-certificate regressions, deliberately independent of raster
    // execution. Pixel output and the host's retained-tile path need a separate
    // renderer/integration oracle; these tests prove only dirty coverage.
    fn ancestor_effect_document(effects: serde_json::Value) -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "d", "name": "ancestor effects",
            "pages": [{"id": "p", "name": "p", "children": ["g"],
                       "background": "#ffffff"}],
            "nodes": {
                "g": {"id": "g", "kind": "group", "width": 100., "height": 100.,
                      "transform": [1., 0., 0., 1., 0., 0.], "fills": [],
                      "clip": false, "children": ["c"], "effects": effects},
                "c": {"id": "c", "kind": "rectangle", "width": 20., "height": 20.,
                      "transform": [1., 0., 0., 1., 480., 20.], "opacity": 1.,
                      "fills": [{"kind": "solid", "color": "#ff0000"}]}
            }
        }))
        .unwrap()
    }

    fn ancestor_shadow_document() -> Document {
        ancestor_effect_document(json!([{
            "kind": "shadow", "x": 64., "y": 0., "radius": 0.,
            "spread": 0., "opacity": 1., "color": "#000000"
        }]))
    }

    fn ancestor_opacity_change(before: &Document) -> (Document, DirtyRegion) {
        let mut after = before.clone();
        after.nodes.get_mut("c").unwrap().opacity = 0.5;
        let damage = dirty_region(
            before,
            &after,
            &[Op::SetOpacity {
                id: "c".into(),
                opacity: 0.5,
            }],
            &grid(),
            [0., 0., 2048., 2048.],
        );
        (after, damage)
    }

    fn assert_ancestor_damage_covers(damage: &DirtyRegion, point: [f64; 2]) {
        assert!(!damage.full, "bounded effect must stay local: {damage:?}");
        let contains = |b: &[f64; 4]| {
            point[0] >= b[0] && point[0] < b[0] + b[2] && point[1] >= b[1] && point[1] < b[1] + b[3]
        };
        assert!(
            contains(&damage.world_bounds.unwrap()),
            "{point:?}: {damage:?}"
        );
        assert!(
            damage.world_rects.iter().any(contains),
            "paint-rectangle certificate missed {point:?}: {damage:?}"
        );
    }

    #[test]
    fn ancestor_shadow_on_outside_child_covers_output_and_next_tile() {
        let before = ancestor_shadow_document();
        let (after, damage) = ancestor_opacity_change(&before);
        // Static witness: the child ends at x=500; its zero-radius parent
        // shadow ends at x=564. Baseline ended at x=502 and omitted tile 1.
        assert_ancestor_damage_covers(&damage, [563., 30.]);
        let b = damage.world_bounds.unwrap();
        assert!(b[0] + b[2] >= 564.);
        assert!(damage.tiles.contains(&[1, 0]), "{damage:?}");
        assert!(
            b[2] < 1024.,
            "do not replace a local proof with canvas-wide damage"
        );
        let patch_damage = patch_damage(&before, &after, &patch(&before, &after));
        assert!(!patch_damage.full);
        let b = patch_damage.bounds.unwrap();
        assert!(b[0] + b[2] >= 564.);
        assert!(
            patch_damage
                .rects
                .unwrap()
                .iter()
                .any(|r| r[0] <= 563. && r[0] + r[2] > 563. && r[1] <= 30. && r[1] + r[3] > 30.)
        );
    }

    #[test]
    fn ancestor_effects_compose_in_post_order_through_nested_groups() {
        let mut before = ancestor_shadow_document();
        before.nodes.insert(
            "outer".into(),
            serde_json::from_value(json!({
                "id": "outer", "kind": "group", "width": 100., "height": 100.,
                "fills": [], "children": ["g"],
                "effects": [{"kind": "shadow", "x": 48., "radius": 0.,
                             "opacity": 1., "color": "#000000"}]
            }))
            .unwrap(),
        );
        before.pages[0].children = vec!["outer".into()];
        let (_, damage) = ancestor_opacity_change(&before);
        // The outer shadow includes the inner shadow: 500 + 64 + 48 = 612.
        assert_ancestor_damage_covers(&damage, [611., 30.]);
        let b = damage.world_bounds.unwrap();
        assert!(b[0] + b[2] >= 612.);
        assert!(b[2] < 1024.);
    }

    #[test]
    fn ancestor_blur_support_expands_completed_child_bounds() {
        let before = ancestor_effect_document(json!([{
            "kind": "blur", "radius": 12., "color": "#000000", "opacity": 1.
        }]));
        let (_, damage) = ancestor_opacity_change(&before);
        // Assert the established 2*radius conservative support policy, not
        // a newly invented kernel extent or a claim about changed pixels.
        assert_ancestor_damage_covers(&damage, [523., 30.]);
        let b = damage.world_bounds.unwrap();
        assert!(b[0] + b[2] >= 500. + 2. * 12.);
    }

    #[test]
    fn ancestor_effects_use_composed_world_scale_without_double_transform() {
        let mut before = ancestor_shadow_document();
        before.nodes.get_mut("g").unwrap().transform = Transform([0., 2., -3., 0., 1200., 0.]);
        let (_, damage) = ancestor_opacity_change(&before);
        // The rotated anisotropic parent maps the shadow offset to (0,128).
        // Its child plus shadow reaches y=1128; max_scale=3 is conservative.
        assert_ancestor_damage_covers(&damage, [1110., 1127.]);
        let b = damage.world_bounds.unwrap();
        assert!(b[1] + b[3] >= 1128.);
        assert!(
            b[1] + b[3] <= 1200.,
            "world coordinates applied twice: {b:?}"
        );
        assert!(damage.tiles.contains(&[2, 2]));
    }

    #[test]
    fn ancestor_effects_keep_conservative_clip_semantics() {
        let mut before = ancestor_shadow_document();
        before.nodes.get_mut("g").unwrap().kind = "frame".into();
        before.nodes.get_mut("g").unwrap().clip = true;
        before.nodes.get_mut("c").unwrap().transform.0[4] = 90.;
        let (_, damage) = ancestor_opacity_change(&before);
        // Clip consumes child content before the parent's shadow, so the
        // shadow of visible content can still extend beyond the clip edge.
        assert_ancestor_damage_covers(&damage, [163., 30.]);
        // Bounds deliberately retain the pre-existing conservative policy
        // of not cropping to logical clip boxes, including fully outside
        // children. This is allowed overinvalidation, not a clip precision test.
        before.nodes.get_mut("c").unwrap().transform.0[4] = 480.;
        let (_, outside) = ancestor_opacity_change(&before);
        assert_ancestor_damage_covers(&outside, [563., 30.]);
        assert!(outside.world_bounds.unwrap()[2] < 1024.);
    }

    #[test]
    fn ancestor_effect_free_groups_do_not_accumulate_stroke_or_aa_padding() {
        let mut before = ancestor_effect_document(json!([]));
        for i in 0..4 {
            let id = format!("outer-{i}");
            let child = before.pages[0].children[0].clone();
            before.nodes.insert(
                id.clone(),
                serde_json::from_value(json!({
                    "id": id, "kind": "group", "width": 100., "height": 100.,
                    "fills": [], "children": [child],
                    "strokes": [{"width": 2., "visible": true,
                                 "paint": {"kind": "solid", "color": "#000000"}}]
                }))
                .unwrap(),
            );
            before.pages[0].children = vec![id];
        }
        let (_, damage) = ancestor_opacity_change(&before);
        assert_eq!(damage.world_bounds, Some([478., 18., 24., 24.]));
        assert!(!damage.tiles.contains(&[1, 0]));
        let parents = parent_map(&before);
        let b = subtree_bounds(&before, &parents, "outer-3", None).unwrap();
        assert_eq!(b, [-10., -10., 502., 110.]);
    }

    #[test]
    fn ancestor_effect_leaf_preserves_original_margin_arithmetic() {
        for (x, y, offset, width) in [
            (0.1, 0.3, 0.1, 0.2),
            (1e12 + 0.125, -1e12 + 0.25, 0.7, 0.3),
            (-1e12 + 0.125, 1e12 + 0.25, 0.1, 0.2),
        ] {
            let mut doc = ancestor_shadow_document();
            let node = doc.nodes.get_mut("g").unwrap();
            node.children.clear();
            node.transform = Transform([1., 0., 0., 1., x, y]);
            node.effects[0].x = offset;
            node.strokes = vec![
                serde_json::from_value(json!({
                    "width": width, "visible": true,
                    "paint": {"kind": "solid", "color": "#000000"}
                }))
                .unwrap(),
            ];
            // Explicit original arithmetic for this identity-scale, 100x100
            // logical group, whose own path is empty. Do not call the new
            // margin helpers to calculate the reference under test.
            let halo = offset;
            let strokes = width * 4.;
            let margin = (halo + strokes) + 2.;
            let expected = [
                x - margin,
                y - margin,
                (100. + x) + margin,
                (100. + y) + margin,
            ];
            let actual = subtree_bounds(&doc, &parent_map(&doc), "g", None).unwrap();
            assert_eq!(
                actual.map(f64::to_bits),
                expected.map(f64::to_bits),
                "leaf arithmetic changed for x={x}, y={y}, offset={offset}, width={width}"
            );
        }
    }

    #[test]
    fn ancestor_effect_move_keeps_old_and_new_shadow_footprints() {
        let before = ancestor_shadow_document();
        let mut after = before.clone();
        after.nodes.get_mut("c").unwrap().transform.0[4] = 960.;
        let damage = dirty_region(
            &before,
            &after,
            &[Op::SetTransform {
                id: "c".into(),
                matrix: after.nodes["c"].transform.0,
            }],
            &grid(),
            [0., 0., 2048., 2048.],
        );
        assert_ancestor_damage_covers(&damage, [563., 30.]);
        assert_ancestor_damage_covers(&damage, [1043., 30.]);
        assert!(damage.tiles.contains(&[2, 0]));
    }

    #[test]
    fn ancestor_effect_delete_keeps_prior_shadow_footprint() {
        let before = ancestor_shadow_document();
        let mut after = before.clone();
        after.nodes.remove("c");
        after.nodes.get_mut("g").unwrap().children.clear();
        let damage = dirty_region(
            &before,
            &after,
            &[Op::RemoveNode { id: "c".into() }],
            &grid(),
            VIEWPORT,
        );
        assert_ancestor_damage_covers(&damage, [563., 30.]);
        assert!(damage.tiles.contains(&[1, 0]));
    }

    #[test]
    fn ancestor_effect_hide_keeps_prior_shadow_footprint() {
        let before = ancestor_shadow_document();
        let mut after = before.clone();
        after.nodes.get_mut("c").unwrap().visible = false;
        let damage = dirty_region(
            &before,
            &after,
            &[Op::SetVisible {
                id: "c".into(),
                visible: false,
            }],
            &grid(),
            VIEWPORT,
        );
        assert_ancestor_damage_covers(&damage, [563., 30.]);
        assert!(damage.tiles.contains(&[1, 0]));
    }

    #[test]
    fn ancestor_effect_nonfinite_support_fails_closed() {
        for invalid in [f64::NAN, f64::INFINITY, 1e308] {
            let before = ancestor_shadow_document();
            let mut after = before.clone();
            // 1e308 has finite extrema but an overflowing expanded extent.
            after.nodes.get_mut("g").unwrap().effects[0].x = invalid;
            let damage = dirty_region(
                &before,
                &after,
                &[Op::SetOpacity {
                    id: "c".into(),
                    opacity: 0.5,
                }],
                &grid(),
                VIEWPORT,
            );
            assert!(damage.full, "invalid support {invalid}: {damage:?}");
            assert_eq!(
                damage.reason,
                Some("non-finite geometry in updated revision")
            );
        }
        let before = ancestor_shadow_document();
        let mut after = before.clone();
        after.nodes.get_mut("g").unwrap().transform.0[0] = 1e308;
        let damage = dirty_region(
            &before,
            &after,
            &[Op::SetOpacity {
                id: "c".into(),
                opacity: 0.5,
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(
            damage.full,
            "finite matrix can overflow composed corners/scale"
        );
    }

    #[test]
    fn insert_reports_new_footprint_and_removal_reports_old() {
        let before = document(json!(["a"]));
        let mut after = before.clone();
        after.nodes.insert(
            "new".into(),
            serde_json::from_value(json!({
                "id": "new", "kind": "rectangle", "width": 30., "height": 30.,
                "transform": [1., 0., 0., 1., 1500., 200.],
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            }))
            .unwrap(),
        );
        after.pages[0].children.push("new".into());
        let inserted = dirty_region(
            &before,
            &after,
            &[Op::InsertNode {
                parent: "p".into(),
                index: 1,
                node: serde_json::from_value(json!({
                    "id": "new", "kind": "rectangle", "width": 30., "height": 30.,
                    "transform": [1., 0., 0., 1., 1500., 200.],
                    "fills": [{"kind": "solid", "color": "#00ff00"}]
                }))
                .unwrap(),
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(!inserted.full);
        assert!(
            inserted.tiles.iter().any(|t| t[0] >= 2),
            "{:?} {:?}",
            inserted.tiles,
            inserted.world_bounds
        );

        let removed = dirty_region(
            &after,
            &before,
            &[Op::RemoveNode { id: "new".into() }],
            &grid(),
            VIEWPORT,
        );
        assert!(!removed.full);
        assert!(removed.tiles.iter().any(|t| t[0] >= 2));
    }

    #[test]
    fn unknown_target_degrades_to_full() {
        let before = document(json!(["a"]));
        let after = before.clone();
        let region = dirty_region(
            &before,
            &after,
            &[Op::SetVisible {
                id: "ghost".into(),
                visible: false,
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(region.full);
        assert_eq!(region.reason, Some("op target missing from both revisions"));
    }

    #[test]
    fn offscreen_changes_report_no_tiles() {
        let mut before = document(json!(["a", "b"]));
        before.nodes.get_mut("a").unwrap().transform.0[4] = 100000.;
        let after = before.clone();
        let region = dirty_region(
            &before,
            &after,
            &[Op::SetOpacity {
                id: "a".into(),
                opacity: 0.5,
            }],
            &grid(),
            VIEWPORT,
        );
        assert!(!region.full);
        assert!(
            region.tiles.is_empty(),
            "viewport clip removed the offscreen change"
        );
    }

    #[test]
    fn deterministic_output() {
        let before = document(json!(["a", "b"]));
        let after = before.clone();
        let op = Op::SetOpacity {
            id: "b".into(),
            opacity: 0.5,
        };
        let first = dirty_region(&before, &after, &[op.clone()], &grid(), VIEWPORT);
        let second = dirty_region(&before, &after, &[op], &grid(), VIEWPORT);
        assert_eq!(first, second);
    }

    #[test]
    fn tile_budget_degrades_to_full() {
        let before = document(json!(["a", "b"]));
        let mut after = before.clone();
        after.nodes.get_mut("a").unwrap().transform.0[4] = 90000.;
        let region = dirty_region(
            &before,
            &after,
            &[Op::SetTransform {
                id: "a".into(),
                matrix: [1., 0., 0., 1., 90000., 24.],
            }],
            &TileGrid::new(1., [0., 0.], 1),
            [0., 0., 100000., 100000.],
        );
        assert!(region.full);
        assert_eq!(region.reason, Some("visible tile budget exceeded"));
    }

    #[test]
    fn rigid_leaf_rotation_is_local_and_a_backdrop_reader_stays_unbounded() {
        let doc = document(json!(["a", "b"]));
        let parents = crate::render_index::Parents::new(&doc);
        let fonts = Fonts::new();
        let mut turned = BTreeMap::new();
        turned.insert("a".into(), Transform([0., 1., -1., 0., 24., 24.]));
        let damage = resolved_leaf_pose_damage(&doc, &parents, &turned, &fonts)
            .expect("plain leaf rotation");
        assert!(!damage.full);
        let bounds = damage.bounds.expect("union");
        assert!(
            bounds[0] <= -16.
                && bounds[1] <= 24.
                && bounds[0] + bounds[2] >= 84.
                && bounds[1] + bounds[3] >= 84.
        );
        assert!(damage.rects.is_some_and(|rects| rects.len() == 2));
        let mut backdrop = doc.clone();
        backdrop.nodes.get_mut("b").unwrap().effects.push(
            serde_json::from_value(
                json!({"kind":"background-blur","radius":4.,"color":"#000000","visible":true}),
            )
            .unwrap(),
        );
        let parents = crate::render_index::Parents::new(&backdrop);
        assert!(resolved_leaf_pose_damage(&backdrop, &parents, &turned, &fonts).is_none());
    }

    #[test]
    fn grouped_leaf_rotation_stays_local_until_the_container_filters() {
        let doc = serde_json::from_value(json!({
            "schemaVersion": 2, "id": "d", "name": "dirty",
            "pages": [{"id": "p", "name": "p", "children": ["g", "far"], "background": "#ffffff"}],
            "nodes": {
                "g": {"id": "g", "kind": "group", "width": 80., "height": 60.,
                    "transform": [1., 0., 0., 1., 24., 24.], "children": ["c"], "fills": []},
                "c": {"id": "c", "kind": "rectangle", "width": 20., "height": 16.,
                    "transform": [1., 0., 0., 1., 10., 10.],
                    "fills": [{"kind": "solid", "color": "#4477dd"}]},
                "far": {"id": "far", "kind": "rectangle", "width": 10., "height": 10.,
                    "transform": [1., 0., 0., 1., 400., 300.],
                    "fills": [{"kind": "solid", "color": "#112233"}]}
            }
        }))
        .unwrap();
        let parents = crate::render_index::Parents::new(&doc);
        let fonts = Fonts::new();
        let mut turned = BTreeMap::new();
        turned.insert("g".into(), Transform([0., -1., 1., 0., 24., 24.]));
        let damage = resolved_leaf_pose_damage(&doc, &parents, &turned, &fonts)
            .expect("plain group rotation");
        assert!(!damage.full);
        let bounds = damage.bounds.expect("union");
        let covers = |x: f64, y: f64| {
            bounds[0] <= x
                && bounds[1] <= y
                && bounds[0] + bounds[2] >= x
                && bounds[1] + bounds[3] >= y
        };
        assert!(covers(34., 34.), "old child missed {bounds:?}");
        assert!(covers(40., 0.), "rotated child missed {bounds:?}");
        assert!(!covers(400., 300.), "far sibling entered {bounds:?}");
        assert!(damage.rects.is_some_and(|rects| rects.len() == 2));
        let mut clipped = doc.clone();
        clipped.nodes.get_mut("g").unwrap().clip = true;
        let parents = crate::render_index::Parents::new(&clipped);
        assert!(resolved_leaf_pose_damage(&clipped, &parents, &turned, &fonts).is_none());
        let mut filtered = doc.clone();
        filtered.nodes.get_mut("g").unwrap().effects.push(
            serde_json::from_value(json!({
                "kind": "blur", "radius": 4., "color": "#000000", "visible": true
            }))
            .unwrap(),
        );
        let parents = crate::render_index::Parents::new(&filtered);
        assert!(resolved_leaf_pose_damage(&filtered, &parents, &turned, &fonts).is_none());
    }

    #[test]
    fn nested_sketch_mask_rotation_repaints_the_owner_and_keeps_a_far_sibling() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 4, "id": "d", "name": "mask-range",
            "pages": [{"id": "p", "name": "p", "children": ["board", "far"], "background": "#ffffff"}],
            "nodes": {
                "board": {"id": "board", "kind": "frame", "width": 220., "height": 180.,
                    "transform": [1., 0., 0., 1., 48., 64.],
                    "fills": [{"kind": "solid", "color": "#f4f1ea"}], "children": ["mask", "mover"]},
                "mask": {"id": "mask", "kind": "rectangle", "mask": true, "maskType": "shape", "maskChain": "start",
                    "width": 200., "height": 150., "transform": [1., 0., 0., 1., 8., 10.],
                    "fills": [{"kind": "solid", "color": "#ffffff"}]},
                "mover": {"id": "mover", "kind": "rectangle", "width": 70., "height": 36.,
                    "transform": [1., 0., 0., 1., 40., 48.],
                    "fills": [{"kind": "solid", "color": "#cc3344"}]},
                "far": {"id": "far", "kind": "rectangle", "width": 30., "height": 24.,
                    "transform": [1., 0., 0., 1., 1400., 900.],
                    "fills": [{"kind": "solid", "color": "#112233"}]}
            }
        })).unwrap();
        let mut turned = doc.clone();
        turned.nodes.get_mut("mover").unwrap().transform = Transform([0., 1., -1., 0., 40., 48.]);
        let patch = crate::editing::DocumentPatch::between(&doc, &turned).unwrap();
        let fonts = Fonts::new();
        let damage = sketch_mask_range(&doc, &turned, &patch, &fonts).expect("nested chain");
        assert!(!damage.full);
        let bounds = damage.bounds.expect("union");
        let covers = |x: f64, y: f64| {
            bounds[0] <= x
                && bounds[1] <= y
                && bounds[0] + bounds[2] >= x
                && bounds[1] + bounds[3] >= y
        };
        assert!(covers(100., 120.), "old mover missed {bounds:?}");
        assert!(covers(88., 182.), "rotated mover missed {bounds:?}");
        assert!(covers(52., 112.), "rotated mover missed {bounds:?}");
        assert!(!covers(1400., 900.), "far sibling entered {bounds:?}");
        let mut backdrop = doc.clone();
        backdrop.nodes.insert("reader".into(), serde_json::from_value(json!({
            "id": "reader", "kind": "rectangle", "width": 90., "height": 50.,
            "transform": [1., 0., 0., 1., 60., 80.],
            "fills": [{"kind": "solid", "color": "#88aacc", "opacity": 0.4}],
            "effects": [{"kind": "background-blur", "radius": 6., "visible": true, "color": "#000000"}]
        })).unwrap());
        backdrop.pages[0].children.push("reader".into());
        let mut backdrop_turned = backdrop.clone();
        backdrop_turned.nodes.get_mut("mover").unwrap().transform =
            Transform([0., 1., -1., 0., 40., 48.]);
        let backdrop_patch =
            crate::editing::DocumentPatch::between(&backdrop, &backdrop_turned).unwrap();
        let backdrop_damage =
            sketch_mask_range(&backdrop, &backdrop_turned, &backdrop_patch, &fonts)
                .expect("overlapping backdrop stays bounded");
        let backdrop_bounds = backdrop_damage.bounds.expect("backdrop union");
        let backdrop_covers = |x: f64, y: f64| {
            backdrop_bounds[0] <= x
                && backdrop_bounds[1] <= y
                && backdrop_bounds[0] + backdrop_bounds[2] >= x
                && backdrop_bounds[1] + backdrop_bounds[3] >= y
        };
        assert!(
            backdrop_covers(70., 90.),
            "overlapping background read missed {backdrop_bounds:?}"
        );
        let mut distant = backdrop.clone();
        distant.nodes.get_mut("reader").unwrap().transform.0[4] = 1400.;
        distant.nodes.get_mut("reader").unwrap().transform.0[5] = 900.;
        let mut distant_turned = distant.clone();
        distant_turned.nodes.get_mut("mover").unwrap().transform =
            Transform([0., 1., -1., 0., 40., 48.]);
        let distant_patch =
            crate::editing::DocumentPatch::between(&distant, &distant_turned).unwrap();
        let distant_damage = sketch_mask_range(&distant, &distant_turned, &distant_patch, &fonts)
            .expect("distant backdrop stays bounded");
        let distant_bounds = distant_damage.bounds.expect("distant union");
        assert!(
            distant_bounds[0] + distant_bounds[2] < 1400.,
            "distant background read was pulled into {distant_bounds:?}"
        );
        let mut page_mask = doc.clone();
        page_mask.pages[0].children = vec!["mask".into(), "mover".into(), "far".into()];
        page_mask.nodes.get_mut("board").unwrap().children.clear();
        let mut page_turned = page_mask.clone();
        page_turned.nodes.get_mut("mover").unwrap().transform =
            Transform([0., 1., -1., 0., 40., 48.]);
        let page_patch = crate::editing::DocumentPatch::between(&page_mask, &page_turned).unwrap();
        assert!(
            sketch_mask_range(&page_mask, &page_turned, &page_patch, &fonts).is_none(),
            "page-root mask stays full"
        );
        let mut engine = crate::renderer::Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let options = serde_json::from_value(json!({"pageId":"p","width":512,"height":512,
            "view":{"x":0.,"y":0.,"zoom":1.},"rasterProfile":"analytic"}))
        .unwrap();
        let before = engine.render(&options).unwrap();
        let admitted = engine.apply_document_patch_with_damage(&patch).unwrap();
        assert!(!admitted.full, "{:?}", admitted.reason);
        let after = engine.render(&options).unwrap();
        let rects = admitted.rects.clone().expect("chain rects");
        let mut changed = 0;
        for (i, (a, b)) in before
            .chunks_exact(4)
            .zip(after.chunks_exact(4))
            .enumerate()
        {
            if a == b {
                continue;
            }
            changed += 1;
            let x = (i % 512) as f64;
            let y = (i / 512) as f64;
            assert!(
                rects
                    .iter()
                    .any(|r| x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]),
                "changed pixel {x},{y} escaped {rects:?}"
            );
        }
        assert!(changed > 0);
        let mut fresh = crate::renderer::Engine::new();
        fresh
            .load_document(&serde_json::to_string(&turned).unwrap())
            .unwrap();
        let presented = engine.render_tiled_frame(&options, Some(&rects)).unwrap();
        assert_eq!(presented.rgba, fresh.render(&options).unwrap());
    }
}

#[cfg(test)]
mod parent_map_reuse_tests {
    use super::*;
    use serde_json::json;

    fn source() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "map-reuse", "name": "map-reuse",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["frame", "blur"]}],
            "nodes": {
                "frame": {"id": "frame", "kind": "frame", "width": 80, "height": 60,
                    "children": ["leaf"], "effects": [{"kind": "blur", "radius": 4, "visible": true, "color": "#000000"}]},
                "leaf": {"id": "leaf", "kind": "rectangle", "width": 16, "height": 20,
                    "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#cc3366"}]},
                "blur": {"id": "blur", "kind": "frame", "width": 48, "height": 48,
                    "transform": [1, 0, 0, 1, 20, 0],
                    "effects": [{"kind": "background-blur", "radius": 6, "visible": true, "color": "#000000"}]}
            }
        })).unwrap()
    }

    fn constructions() -> usize {
        PARENT_MAP_CONSTRUCTIONS.with(|count| count.get())
    }
    fn reset_constructions() {
        PARENT_MAP_CONSTRUCTIONS.with(|count| count.set(0));
    }

    #[test]
    fn bounded_patch_builds_only_its_existing_parent_map_pair() {
        let before = source();
        before.validate().unwrap();
        let mut after = before.clone();
        after.nodes.get_mut("leaf").unwrap().transform.0[4] = 14.375;
        let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
        reset_constructions();
        let damage = patch_damage(&before, &after, &patch);
        assert!(
            !damage.full,
            "this case must reach bounded background-read propagation"
        );
        assert_eq!(
            constructions(),
            2,
            "parent_index has distinct semantics and is not counted"
        );
    }

    #[test]
    fn supplied_maps_match_owned_maps_for_background_closure_and_empty_damage() {
        let before = source();
        let mut after = before.clone();
        after.nodes.get_mut("leaf").unwrap().transform.0[4] = 14.375;
        let ops = [Op::SetTransform {
            id: "leaf".into(),
            matrix: after.nodes["leaf"].transform.0,
        }];
        let before_parents = parent_map(&before);
        let after_parents = parent_map(&after);
        for rects in [vec![[10., 10., 20., 24.]], Vec::new()] {
            let mut owned = full();
            for rect in rects {
                let bounds = [rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]];
                add_paint_rect(&mut owned, bounds);
                union_box(owned.world_bounds.as_mut().unwrap(), bounds);
            }
            let mut supplied = owned.clone();
            let owned_result = propagate_background_reads(
                &before,
                &after,
                &mut owned,
                None,
                &ops,
                &mut Default::default(),
                None,
                None,
            );
            reset_constructions();
            let supplied_result = propagate_background_reads(
                &before,
                &after,
                &mut supplied,
                None,
                &ops,
                &mut Default::default(),
                Some([&before_parents, &after_parents]),
                None,
            );
            assert_eq!(supplied_result, owned_result);
            assert_eq!(
                supplied, owned,
                "same arithmetic, activation order and output damage"
            );
            assert_eq!(
                constructions(),
                0,
                "borrowed exact maps are not reconstructed"
            );
        }
    }

    #[test]
    fn standalone_clipped_translation_reuses_one_scoped_parent_map() {
        let document = source();
        let fonts = Fonts::new();
        reset_constructions();
        let damage = clipped_translation_damage(
            &document,
            vec![[0., 0., 30., 30.]],
            vec!["frame".into()],
            &fonts,
        );
        assert!(!damage.full);
        assert_eq!(
            constructions(),
            1,
            "before and after use the same document hierarchy"
        );
        let bounds = damage.bounds.unwrap();
        assert!(
            bounds[0] <= 0. && bounds[0] + bounds[2] >= 68.,
            "damage includes the overlapping backdrop reader: {bounds:?}"
        );
    }

    #[test]
    fn page_parent_sentinels_are_not_replaced_by_parent_index() {
        let document = source();
        let map = parent_map(&document);
        let index = parent_index(&document);
        assert_eq!(map.get("frame"), Some(&"p"));
        assert_eq!(index.get("frame"), None);
        assert_eq!(map.get("leaf"), Some(&"frame"));
        assert_eq!(index.get("leaf"), Some(&"frame"));
    }
}

#[cfg(test)]
mod damage_fact_tests {
    use super::*;
    use serde_json::json;

    type Decorate = fn(&mut Document);
    type Edit = fn(&mut Document);

    /// Page `p` holding `a` (x = 10..70, y = 10..50) and `b` (x = 120..180).
    fn scene(decorate: Decorate) -> Document {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 20, "id": "facts", "name": "facts",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
            "nodes": {
                "a": {"id": "a", "kind": "rectangle", "width": 60, "height": 40,
                      "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#4477dd"}]},
                "b": {"id": "b", "kind": "rectangle", "width": 60, "height": 40,
                      "transform": [1, 0, 0, 1, 120, 10], "fills": [{"kind": "solid", "color": "#44aa77"}]}
            }
        })).unwrap();
        decorate(&mut doc);
        doc
    }

    fn plain(_: &mut Document) {}

    /// An ordinary effect: not a backdrop, so it revokes no proof.
    fn shadow(doc: &mut Document) {
        doc.nodes.get_mut("a").unwrap().effects = serde_json::from_value(json!([
            {"kind": "shadow", "radius": 4, "x": 2, "y": 3, "color": "#000000"}
        ]))
        .unwrap();
    }

    /// `count` backdrop readers, `spacing` apart, each spanning the page width.
    fn add_blurs(doc: &mut Document, count: usize, spacing: f64) {
        for index in 0..count {
            let id = format!("lens{index}");
            doc.nodes.insert(
                id.clone(),
                serde_json::from_value(json!({
                    "id": id, "kind": "rectangle", "width": 240, "height": 60,
                    "transform": [1, 0, 0, 1, 0, index as f64 * spacing],
                    "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                    "effects": [{"kind": "background-blur", "radius": 8, "color": "#000000"}]
                }))
                .unwrap(),
            );
            doc.pages[0].children.push(id);
        }
    }

    fn blur(doc: &mut Document) {
        add_blurs(doc, 1, 0.);
    }

    fn glass(doc: &mut Document) {
        blur(doc);
        let effect = &mut doc.nodes.get_mut("lens0").unwrap().effects[0];
        effect.kind = "glass".into();
        effect.amount = 2.;
    }

    fn connector(doc: &mut Document) {
        doc.nodes.insert(
            "wire".into(),
            serde_json::from_value(json!({
                "id":"wire","kind":"rectangle","width":60.,"height":4.,
                "transform":[1.,0.,0.,1.,200.,200.],
                "connector":{"from":{"point":{"x":10.,"y":10.},"nodeId":"a"},
                             "to":{"point":{"x":90.,"y":10.},"nodeId":"b"},"style":"straight"}
            }))
            .unwrap(),
        );
        doc.pages[0].children.push("wire".into());
    }

    /// One of each dependency: a connector, a glass lens and a blur lens.
    fn everything(doc: &mut Document) {
        connector(doc);
        add_blurs(doc, 2, 300.);
        let effect = &mut doc.nodes.get_mut("lens0").unwrap().effects[0];
        effect.kind = "glass".into();
        effect.amount = 2.;
    }

    fn edits() -> Vec<(&'static str, Edit)> {
        let translate: Edit = |doc| doc.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
        let resize: Edit = |doc| doc.nodes.get_mut("a").unwrap().width += 10.;
        let fill: Edit = |doc| doc.nodes.get_mut("a").unwrap().fills[0].color = "#aa3366".into();
        let shadow_edit: Edit = shadow;
        let add_blur: Edit = |doc| {
            doc.nodes.get_mut("b").unwrap().effects = serde_json::from_value(
                json!([{"kind":"background-blur","radius":8,"color":"#000000"}]),
            )
            .unwrap();
        };
        // A validated removal takes the node out of the page graph as well;
        // a document that still lists a missing child is not an input the
        // Engine can produce (see the note on `no_background_blurs`).
        let remove: Edit = |doc| {
            drop(doc.nodes.remove("a"));
            doc.pages[0].children.retain(|id| id != "a");
        };
        let insert: Edit = |doc| {
            doc.nodes.insert(
                "c".into(),
                serde_json::from_value(json!({
                    "id":"c","kind":"rectangle","width":30,"height":30,
                    "transform":[1,0,0,1,50,50],"fills":[{"kind":"solid","color":"#aa3366"}]
                }))
                .unwrap(),
            );
            doc.pages[0].children.push("c".into());
        };
        vec![
            ("translate", translate),
            ("resize", resize),
            ("fill", fill),
            ("shadow", shadow_edit),
            ("add blur", add_blur),
            ("remove", remove),
            ("insert", insert),
        ]
    }

    /// Keep only the proofs selected by `mask`, so every gate is also exercised
    /// on its own.
    fn masked(facts: DamageFacts, mask: u8) -> DamageFacts {
        DamageFacts {
            no_connectors: facts.no_connectors && mask & 1 != 0,
            no_glass: facts.no_glass && mask & 2 != 0,
            no_background_blurs: facts.no_background_blurs && mask & 4 != 0,
        }
    }

    #[test]
    fn proofs_of_absence_never_change_an_answer() {
        let fonts = Fonts::new();
        let scenes: [(&str, Decorate); 6] = [
            ("plain", plain),
            ("shadow", shadow),
            ("connector", connector),
            ("blur", blur),
            ("glass", glass),
            ("everything", everything),
        ];
        for (name, decorate) in scenes {
            let before = scene(decorate);
            let exact = DamageFacts::of_document(&before);
            for (edit, apply) in edits() {
                let mut after = before.clone();
                apply(&mut after);
                let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
                assert_eq!(
                    exact.admitting_patch(&patch),
                    DamageFacts::of_document(&after),
                    "{name} / {edit}: the nodes a patch installs are its whole change to the facts"
                );
                let reference = patch_damage_with_fonts(&before, &after, &patch, &fonts);
                for mask in 0..8 {
                    let facts = masked(exact.admitting_patch(&patch), mask);
                    assert_eq!(
                        patch_damage_indexed(&before, &after, &patch, &fonts, facts),
                        reference,
                        "{name} / {edit} / two revisions / mask {mask}"
                    );
                }
                // One revision on both sides.
                let same = patch_damage_with_fonts(&before, &before, &patch, &fonts);
                for mask in 0..8 {
                    let facts = masked(exact, mask);
                    assert_eq!(
                        patch_damage_indexed(&before, &before, &patch, &fonts, facts),
                        same,
                        "{name} / {edit} / one revision / mask {mask}"
                    );
                }
                assert_eq!(
                    resolved_material_damage_indexed(&before, &patch, &fonts, exact),
                    resolved_material_damage(&before, &patch, &fonts),
                    "{name} / {edit} / resolved material"
                );
            }
        }
    }

    #[test]
    fn one_revision_keeps_the_reader_budget_of_two() {
        let fonts = Fonts::new();
        for count in [0usize, 1, 255, 256, 257, 300, 512, 513, 600] {
            let mut before = scene(plain);
            add_blurs(&mut before, count, 90.);
            let mut after = before.clone();
            after.nodes.get_mut("a").unwrap().transform.0[4] += 24.;
            let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
            let two = patch_damage_with_fonts(&before, &after, &patch, &fonts);
            let one = resolved_material_damage(&before, &patch, &fonts);
            // Two traversals of the same readers used to fill one 512-candidate
            // budget; the single traversal keeps the half it used to fill.
            assert_eq!(one.full, count >= 257, "{count} readers");
            assert_eq!(
                (one.full, one.reason),
                (two.full, two.reason),
                "{count} readers"
            );
        }
    }

    #[test]
    fn facts_agree_with_the_index() {
        let decorates: [Decorate; 6] = [plain, shadow, connector, blur, glass, everything];
        for decorate in decorates {
            let doc = scene(decorate);
            let index = crate::render_index::RenderIndex::new(&doc);
            let facts = DamageFacts::of_document(&doc);
            assert_eq!(facts.no_connectors, !index.has_connectors);
            assert_eq!(facts.no_glass, !index.has_glass_backdrop);
            assert_eq!(facts.no_background_blurs, index.background_blurs.is_empty());
        }
        assert_eq!(
            DamageFacts::of_document(&scene(everything)),
            DamageFacts::UNKNOWN
        );
        assert_eq!(
            DamageFacts::of_document(&scene(plain)),
            DamageFacts {
                no_connectors: true,
                no_glass: true,
                no_background_blurs: true,
            }
        );
        assert!(
            DamageFacts::of_document(&scene(shadow)).no_glass,
            "an ordinary effect is not a backdrop"
        );
    }
}

#[cfg(test)]
mod page_control_tests {
    use super::*;
    use serde_json::json;
    fn document() -> Document {
        serde_json::from_value(json!({"schemaVersion":20,"id":"d","name":"page-proof","pages":[{"id":"p","name":"p","children":["group"],"background":"#fff"}],"nodes":{
        "group":{"id":"group","kind":"group","width":1,"height":1,"transform":[1.25,0.125,-0.375,0.75,1000.125,-928.375],"children":["curve"],"effects":[{"kind":"shadow","radius":3.75,"x":-2.25,"color":"#000000"}]},
        "curve":{"id":"curve","kind":"vector","width":10,"height":10,"transform":[0.5,-0.2,0.125,1.3,-1000.125,928.375],"vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[-20,1]},{"cubic":[-100,30,280,-140,110,80]},{"line":[4,170]},"close"]},"strokes":[{"width":3.25,"paint":{"kind":"solid","color":"#000000"}}],"effects":[{"kind":"gaussian-blur","radius":1.125,"color":"#000000"}]}
    }})).unwrap()
    }
    #[test]
    fn page_controls_enclose_original_geometry_with_affine_effects_and_fallbacks() {
        for offset in [0., 2.] {
            let mut d = document();
            d.nodes.get_mut("curve").unwrap().path_offset = offset;
            for scale in [0.001, 0.125, 1., 1.25, 19., 64., 128.] {
                let camera = Transform([scale, 0., 0., scale, 0.25, -0.375]);
                let fonts = Fonts::new();
                let old = subtree_bounds_from(&d, "group", camera, Some(&fonts), true).unwrap();
                let new = page_paint_rects(&d, "p", &fonts, camera).unwrap()[0];
                assert!(
                    new[0] <= old[0] && new[1] <= old[1] && new[2] >= old[2] && new[3] >= old[3],
                    "offset={offset}, scale={scale}: {new:?} vs {old:?}"
                );
                if offset != 0. {
                    assert_eq!(new, old)
                }
            }
        }
    }
    #[test]
    fn covered_output_declines_only_useless_background_sampling() {
        let mut d = document();
        let root = d.nodes.get_mut("group").unwrap();
        root.width = 1000.;
        root.height = 1000.;
        root.transform = Transform::default();
        for scale in [0.125, 1., 19., 64.] {
            for shift in [[0., 0.], [17.25, -9.375]] {
                let camera = Transform([scale, 0., 0., scale, 0., 0.]);
                let output = crate::math::Rect::new(32, 32, 32, 32);
                assert!(!page_background_can_sample(&d, "p", camera, shift, output));
                let full = page_paint_rects(&d, "p", &Fonts::new(), camera).unwrap()[0];
                assert!(
                    full[0] + shift[0] <= 32.
                        && full[1] + shift[1] <= 32.
                        && full[2] + shift[0] >= 64.
                        && full[3] + shift[1] >= 64.
                );
                assert!(page_background_can_sample(
                    &d,
                    "p",
                    camera,
                    shift,
                    crate::math::Rect::new(1000000, 0, 64, 64)
                ));
            }
        }
    }
    #[test]
    fn empty_stage_keeps_disjoint_paint_and_real_white_shapes_remain_paint() {
        let mut d:Document=serde_json::from_value(json!({"schemaVersion":20,"id":"s","name":"s","pages":[{"id":"p","name":"p","children":["stage"],"background":"#ffffff"}],"nodes":{
            "stage":{"id":"stage","kind":"frame","width":10000,"height":10000,"blend":"pass-through","children":["a","b"],"transform":[1.25,0.25,-0.125,0.75,10.125,-8.5]},
            "a":{"id":"a","kind":"rectangle","width":100,"height":100,"fills":[{"kind":"solid","color":"#ffffff"}]},
            "b":{"id":"b","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,4000,4000],"fills":[{"kind":"solid","color":"#abcdef"}]}
        }})).unwrap();
        let fonts = Fonts::new();
        let camera = Transform([2., 0., 0., 2., 0.125, 0.375]);
        let sparse = page_paint_rects(&d, "p", &fonts, camera).unwrap();
        assert_eq!(sparse.len(), 2);
        let matrix = camera.concat(d.nodes["stage"].transform);
        let outward = |bounds: [f64; 4]| {
            [
                bounds[0].floor(),
                bounds[1].floor(),
                bounds[2].ceil(),
                bounds[3].ceil(),
            ]
        };
        assert_eq!(
            sparse[0],
            outward(subtree_bounds_from(&d, "a", matrix, Some(&fonts), true).unwrap())
        );
        assert_eq!(
            sparse[1],
            outward(subtree_bounds_from(&d, "b", matrix, Some(&fonts), true).unwrap())
        );
        assert!(page_background_can_sample(
            &d,
            "p",
            camera,
            [0., 0.],
            crate::math::Rect::new(500, 500, 64, 64)
        ));
        // A white rectangle is paint even on a white page: it may occlude a
        // preceding object. Only an empty container's selection box disappears.
        d.nodes.get_mut("stage").unwrap().fills = d.nodes["a"].fills.clone();
        assert_eq!(page_paint_rects(&d, "p", &fonts, camera).unwrap().len(), 1);
        d.nodes.get_mut("stage").unwrap().fills.clear();
        d.nodes.get_mut("stage").unwrap().clip = true;
        assert_eq!(page_paint_rects(&d, "p", &fonts, camera).unwrap().len(), 1);
    }
    #[test]
    fn cancelled_page_proof_stops_before_curve_expansion() {
        let d = document();
        let fonts = Fonts::new();
        let stopped = crate::render_cancellation::with_probe(
            || true,
            || page_paint_rects(&d, "p", &fonts, Transform::default()),
        );
        assert!(stopped.is_none());
        assert!(page_paint_rects(&d, "p", &fonts, Transform::default()).is_some());
    }
    #[test]
    fn indexed_leaf_pose_damage_matches_full_patch_damage_with_background_blurs() {
        let doc:Document=serde_json::from_value(json!({
            "schemaVersion":20,"id":"d","name":"blurs",
            "pages":[{"id":"p","name":"p","children":["board"],"background":"#ffffff"}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":1000,"height":1000,"clip":true,"children":["grp","blur1","blur2","far"]},
                "grp":{"id":"grp","kind":"group","width":200,"height":200,"children":["leaf"]},
                "leaf":{"id":"leaf","kind":"rectangle","width":40,"height":40,"transform":[1,0,0,1,50,50],"fills":[{"kind":"solid","color":"#ff0000"}]},
                "blur1":{"id":"blur1","kind":"rectangle","width":120,"height":120,"transform":[1,0,0,1,150,150],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":12,"visible":true,"color":"#000000"}]},
                "blur2":{"id":"blur2","kind":"rectangle","width":120,"height":120,"transform":[1,0,0,1,240,150],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":12,"visible":true,"color":"#000000"}]},
                "far":{"id":"far","kind":"rectangle","width":50,"height":50,"transform":[1,0,0,1,800,800],"fills":[{"kind":"solid","color":"#00000033"}],"effects":[{"kind":"background-blur","radius":10,"visible":true,"color":"#000000"}]}
            }
        })).unwrap();
        let fonts = Fonts::new();
        let index = crate::render_index::RenderIndex::new(&doc);
        // Move leaf into blur1 (which chains into blur2, while far stays untouched)
        let moved_t = Transform([1., 0., 0., 1., 170., 170.]);
        let mut after = doc.clone();
        after.nodes.get_mut("leaf").unwrap().transform = moved_t;
        let patch = crate::editing::DocumentPatch::between(&doc, &after).unwrap();
        let expected = patch_damage_with_fonts(&doc, &after, &patch, &fonts);
        let fast = resolved_leaf_pose_damage_indexed(
            &doc,
            &index,
            &BTreeMap::from([("leaf".into(), moved_t)]),
            &fonts,
        )
        .unwrap();
        assert_eq!(fast.full, expected.full);
        assert_eq!(fast.bounds, expected.bounds);
        assert_eq!(fast.rects, expected.rects);
        assert_eq!(fast.translation_only, Some(true));
        assert_eq!(fast.rects.as_ref().unwrap().len(), 4);
        // Moving the board container that contains background-blurs must fail closed (None)
        assert!(
            resolved_leaf_pose_damage_indexed(
                &doc,
                &index,
                &BTreeMap::from([("board".into(), Transform([1., 0., 0., 1., 10., 0.]))]),
                &fonts
            )
            .is_none()
        );
        // Adding noise makes RenderIndex::preserved_by reject and indexed damage return None
        let mut noisy = doc.clone();
        noisy.nodes.get_mut("far").unwrap().effects.push(
            serde_json::from_value(
                json!({"kind":"noise","radius":2,"visible":true,"color":"#000000"}),
            )
            .unwrap(),
        );
        assert!(!crate::render_index::RenderIndex::preserved_by(
            &doc,
            &crate::editing::DocumentPatch::between(&doc, &noisy).unwrap()
        ));
        let noisy_idx = crate::render_index::RenderIndex::new(&noisy);
        assert!(
            resolved_leaf_pose_damage_indexed(
                &noisy,
                &noisy_idx,
                &BTreeMap::from([("leaf".into(), moved_t)]),
                &fonts
            )
            .is_none()
        );
    }

    #[test]
    fn indexed_pose_damage_handles_500_moved_leaves_and_matches_full_patch_damage() {
        let mut nodes = serde_json::Map::new();
        let mut group_children = Vec::with_capacity(2000);
        for i in 0..2000 {
            let id = format!("leaf-{i:04}");
            let kind = if i % 3 == 0 { "ellipse" } else { "rectangle" };
            let x = (i % 40) as f64 * 32.0;
            let y = 300.0 + (i / 40) as f64 * 28.0;
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": kind,
                    "width": 25.0,
                    "height": 20.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, x, y],
                    "fills": [{"kind": "solid", "color": "#3366ff"}]
                }),
            );
            group_children.push(id);
        }
        nodes.insert(
            "grp".into(),
            json!({
                "id": "grp",
                "kind": "group",
                "width": 1400.0,
                "height": 1800.0,
                "children": group_children
            }),
        );
        nodes.insert(
            "board".into(),
            json!({
                "id": "board",
                "kind": "frame",
                "width": 1600.0,
                "height": 2000.0,
                "clip": true,
                "children": ["grp"]
            }),
        );
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 3,
            "id": "d-500",
            "name": "d-500",
            "pages": [{"id": "p", "name": "p", "children": ["board"], "background": "#ffffff"}],
            "nodes": nodes
        }))
        .unwrap();
        let fonts = Fonts::new();
        let index = crate::render_index::RenderIndex::new(&doc);
        let mut after = doc.clone();
        let mut transforms = BTreeMap::new();
        for i in 0..500 {
            let id = format!("leaf-{i:04}");
            let mut t = doc.nodes[&id].transform;
            t.0[4] += 48.0;
            t.0[5] += 36.0;
            after.nodes.get_mut(&id).unwrap().transform = t;
            transforms.insert(id, t);
        }
        let patch = crate::editing::DocumentPatch::between(&doc, &after).unwrap();
        let expected = patch_damage_with_fonts(&doc, &after, &patch, &fonts);
        let fast = resolved_leaf_pose_damage_indexed(&doc, &index, &transforms, &fonts)
            .expect("500-leaf translation must stay on indexed pose damage fast path");
        assert_eq!(fast.full, expected.full);
        assert_eq!(fast.bounds, expected.bounds);
        assert_eq!(fast.rects, expected.rects);
        assert_eq!(fast.translation_only, Some(true));
    }
}
