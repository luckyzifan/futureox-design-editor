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
    /// No paint consumes a pattern source node.
    pub(crate) no_patterns: bool,
    /// No node owns a repeat transform.
    pub(crate) no_repeats: bool,
}

impl DamageFacts {
    pub(crate) const UNKNOWN: Self = Self {
        no_connectors: false,
        no_glass: false,
        no_background_blurs: false,
        no_patterns: false,
        no_repeats: false,
    };

    /// Narrow by one node a patch is about to install. Only ever a proof of
    /// absence is lost; a patch cannot create one.
    pub(crate) fn admitting(mut self, node: &Node) -> Self {
        self.no_connectors &= node.connector.is_none();
        self.no_repeats &= node.repeat.is_none();
        self.no_patterns &= !node
            .fills
            .iter()
            .chain(node.strokes.iter().map(|stroke| &stroke.paint))
            .any(|paint| paint.kind == "pattern" && paint.source_node_id.is_some());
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
            no_patterns: true,
            no_repeats: true,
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
        || old.repeat.is_some()
        || old.layout.is_some()
        || old.sizing.is_some()
        || !old.effects.is_empty()
        || old.children.is_empty()
        || new.children.len() != old.children.len() + 1
        || new.children.last() != Some(id)
        || short
            .pages
            .iter()
            .flat_map(|p| p.children.iter())
            .filter(|child| *child == frame_id)
            .count()
            != 1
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
    // A plain stroke leaf appended to (or removed from) a plain page-root
    // frame has one exact world-space footprint. Without connectors, backdrop
    // readers, pattern consumers or repeats there is no cross-node propagation
    // to discover, so avoid building whole-document parent maps for it.
    if let Some(frame_id) = stroke_parent
        && !resolved_material
        && facts.no_connectors
        && facts.no_glass
        && facts.no_background_blurs
        && facts.no_patterns
        && facts.no_repeats
        && before.animations.is_empty()
        && after.animations.is_empty()
        && let Some((stroke_id, next)) = patch
            .nodes
            .iter()
            .find(|(id, _)| before.nodes.contains_key(*id) != after.nodes.contains_key(*id))
        && next.is_some() != before.nodes.contains_key(stroke_id)
    {
        let (short, long) = if next.is_some() {
            (before, after)
        } else {
            (after, before)
        };
        if !short.nodes.contains_key(stroke_id)
            && let (Some(_stroke), Some(frame)) =
                (long.nodes.get(stroke_id.as_str()), long.nodes.get(frame_id))
            && let Some(bounds) =
                subtree_bounds_from(long, stroke_id.as_str(), frame.transform, fonts, false)
            && bounds.iter().all(|value| value.is_finite())
            && bounds[2] >= bounds[0]
            && bounds[3] >= bounds[1]
        {
            let rect = [
                bounds[0],
                bounds[1],
                bounds[2] - bounds[0],
                bounds[3] - bounds[1],
            ];
            return PatchDamage {
                full: false,
                reason: None,
                bounds: Some(rect),
                rects: Some(vec![rect]),
                translation_only: None,
            };
        }
    }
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
    // requires a plain top-level frame with an unchanged child stack, on any
    // page (multi-board pages included). Only a stroke in the last page root
    // is topmost across the whole page; otherwise backdrop readers still run.
    let stroke_topmost = stroke_parent.is_some_and(|frame| {
        before
            .pages
            .iter()
            .any(|p| p.children.last().map(String::as_str) == Some(frame))
    });
    let final_stroke = !same_document
        && !resolved_material
        && edited.len() == 1
        && (final_page_stroke || stroke_topmost);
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
mod tests;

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
mod damage_fact_tests;

#[cfg(test)]
mod page_control_tests;
