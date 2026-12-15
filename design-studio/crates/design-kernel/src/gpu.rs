//! Device-independent interval geometry/display list. CPU and GPU use the same
//! binary64 scanline crossings; GPUs evaluate coverage and all color operations.
//! The packet contains no CPU-rendered pixels or coverage bitmaps.
use crate::{
    font::Fonts,
    math::{Point, Rect, Transform},
    renderer::{Engine, RenderOptions},
    scene::{Document, Effect, Node, Paint},
    stroke,
};
use serde::Serialize;
mod dense_coverage;
mod dense_paint;
mod fragments;
#[cfg(test)]
mod page_dependency_tests;
pub mod scene_plan;
mod scratch;
mod source_filter;
mod source_occlusion;
mod suffix;
pub use futureox_design_gpu_packet::shaders::{
    BYTE_VECTOR_SHADER, SOLID_BATCH_SHADER, VECTOR_SHADER, area_shader, exact_filter_shader,
};
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

/// Camera-scoped cache of the geometry-prepare phase shared by every tile of
/// one render request. The retained guard may be the union of the request's
/// crops. `flatten_for_fill` replaces curves outside that guard with chords, so
/// a wider guard is not a superset of a tile guard: on a real FIG the published
/// rect of `fig-0-8200` moved from y=131,h=195 to y=90,h=236. Scene emission
/// therefore prepares again against the tile's own guard. The retained map
/// stays on the requested window for incremental edits. Programs are dropped
/// when that emission guard changes so a neighbouring tile cannot reuse a
/// crop compiled from different contours.
/// One active entry plus bounded inactive camera variants are retained. All
/// variants remain keyed by exact document/font geometry lineage.
type CameraPrepareKey = (
    u64,
    String,
    (f64, f64, f64),
    (i32, i32, u32, u32),
    bool,
    Option<crate::animation::Sample>,
);
type PreparedGeometry = HashMap<String, crate::geometry_snapshot::Prepared>;

fn prepared_bytes(prepared: &PreparedGeometry) -> usize {
    let contours = |cs: &Vec<crate::path::Contour>| {
        cs.capacity() * std::mem::size_of::<crate::path::Contour>()
            + cs.iter()
                .map(|c| c.points.capacity() * std::mem::size_of::<Point>())
                .sum::<usize>()
    };
    prepared.capacity() * 192
        + prepared
            .iter()
            .map(|(id, entry)| {
                id.capacity()
                    + contours(&entry.fill)
                    + entry.strokes.iter().map(|s| contours(s)).sum::<usize>()
            })
            .sum::<usize>()
}

pub(crate) struct CameraPrepare {
    pub(crate) key: CameraPrepareKey,
    pub(crate) prepared: Arc<HashMap<String, crate::geometry_snapshot::Prepared>>,
    programs: ProgramCache,
    /// Emission guard the cached programs were compiled from. A wider retained
    /// map can serve several tiles; their contours are not interchangeable.
    program_guard: Option<(i32, i32, u32, u32)>,
    fragments: fragments::FragmentCache,
    metadata: Option<CameraMetadata>,
    /// Unmodified whole-page support used when this guard was built.
    cull_revision: Option<(u64, bool, bool)>,
    zoom_bounds: Option<Arc<crate::zoom_support::ZoomBounds>>,
    reuses: u64,
    incomplete: bool,
    retained_nodes: usize,
    incremental: bool,
    leaf_root_segments: Option<usize>,
    missing_leaf_roots: std::collections::BTreeSet<String>,
    root_prepares: usize,
    /// One integer device-pixel translation of every page root since the
    /// programs currently in `programs` were compiled. Consumed by the next
    /// scene compile. `None` means those programs cannot be shifted.
    device_shift: Option<(i32, i32)>,
}
impl CameraPrepare {
    fn retained_bytes(&self) -> usize {
        self.programs.bytes
            + self.fragments.bytes
            + self.zoom_bounds.as_ref().map_or(0, |map| {
                map.capacity() * 144 + map.keys().map(|id| id.capacity()).sum::<usize>()
            })
            + prepared_bytes(&self.prepared)
            + self
                .missing_leaf_roots
                .iter()
                .map(|id| id.capacity() + 64)
                .sum::<usize>()
    }
    /// Coverage programs and encoded fragments are derived from the prepared
    /// contours. An inactive camera can release them without invalidating its
    /// exact geometry, guard, or document lineage.
    fn discard_programs(&mut self) -> usize {
        let bytes = self.programs.bytes + self.fragments.bytes;
        if bytes != 0 {
            self.programs = ProgramCache::default();
            self.fragments = fragments::FragmentCache::default();
            self.program_guard = None;
            self.device_shift = None;
        }
        bytes
    }
    /// Share prepared contours (`Arc::make_mut` copy-on-write) across a derived
    /// static interaction lane without duplicating transient GPU program caches.
    pub(crate) fn fork_without_programs(&self) -> Self {
        Self {
            key: self.key.clone(),
            prepared: Arc::clone(&self.prepared),
            programs: ProgramCache::default(),
            program_guard: None,
            fragments: fragments::FragmentCache::default(),
            metadata: self.metadata,
            cull_revision: self.cull_revision,
            zoom_bounds: self.zoom_bounds.clone(),
            reuses: 0,
            incomplete: self.incomplete,
            retained_nodes: self.retained_nodes,
            incremental: self.incremental,
            leaf_root_segments: self.leaf_root_segments,
            missing_leaf_roots: self.missing_leaf_roots.clone(),
            root_prepares: 0,
            device_shift: None,
        }
    }
    pub(crate) fn paint_changed(
        &mut self,
        revision: u64,
        doc: &Document,
        ids: impl Iterator<Item = String>,
        parents: &impl crate::render_index::ParentLookup,
        focus_only: bool,
    ) {
        self.key.0 = revision;
        if self.device_shift.is_some() {
            self.programs.discard_shift_sources();
            self.device_shift = None;
        }
        if !self.incomplete {
            self.cull_revision = self.cull_revision.map(|(_, q, m)| (revision, q, m));
        }
        // Opacity and other effects can change backdrop/geometry predicates.
        // Radial focus alone changes neither this metadata nor the outset map.
        if !focus_only {
            self.metadata = None;
            self.zoom_bounds = None;
            self.leaf_root_segments = None;
            self.missing_leaf_roots.clear();
        }
        self.fragments.invalidate_tree(doc, ids, parents);
        self.programs.reserve(self.fragments.bytes);
        self.incremental = true;
    }
    /// Pure sibling reorder inside a non-layout container (or page root list):
    /// descendant matrices, bounds, coverage programs, and fragments are all
    /// invariant. Only the reordered container(s) and their ancestors need fresh
    /// fragment assembly.
    pub(crate) fn children_reordered(
        &mut self,
        revision: u64,
        ids: impl Iterator<Item = String>,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        self.key.0 = revision;
        if self.device_shift.is_some() {
            self.programs.discard_shift_sources();
            self.device_shift = None;
        }
        if !self.incomplete {
            self.cull_revision = self.cull_revision.map(|(_, q, m)| (revision, q, m));
        }
        self.fragments.invalidate_ancestors(ids, parents);
        self.programs.reserve(self.fragments.bytes);
        self.incremental = true;
    }
    /// Affine interaction edits (rotation/scale) reuse the translation dirty
    /// set — moved subtree plus ancestors — but a changed linear part can move
    /// device-space effect margins (radius × scale) and the guard padding, so
    /// the camera metadata summary must be rebuilt instead of retained.
    pub(crate) fn transformed(
        &mut self,
        doc: &Document,
        ids: impl Iterator<Item = String>,
        revision: u64,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        self.translated(doc, ids, revision, parents, None);
        self.metadata = None;
    }
    /// Patch invalidation when some containers change only own geometry (such
    /// as width/height on a plain frame whose transform is bit-identical) while
    /// others may also change transform/subtree placement. Unchanged children
    /// under an own-geometry-only container keep their composed device matrix,
    /// flattened contours, and exact-crop coverage programs.
    pub(crate) fn geometry_patched(
        &mut self,
        doc: &Document,
        own_only_ids: impl Iterator<Item = String>,
        subtree_ids: impl Iterator<Item = String>,
        revision: u64,
        parents: &impl crate::render_index::ParentLookup,
        clear_metadata: bool,
    ) {
        let mut dirty_geometry = std::collections::HashSet::new();
        let mut dirty_fragments = std::collections::HashSet::new();
        let mut fragment_stack: Vec<String> = Vec::new();
        for id in own_only_ids {
            parents.for_each_ancestor(&id, |anc| {
                dirty_geometry.insert(anc.to_owned());
                dirty_fragments.insert(anc.to_owned());
            });
            dirty_geometry.insert(id.clone());
            fragment_stack.push(id);
        }
        for id in subtree_ids {
            parents.for_each_ancestor(&id, |anc| {
                dirty_geometry.insert(anc.to_owned());
                dirty_fragments.insert(anc.to_owned());
            });
            let mut stack = vec![id];
            while let Some(cur) = stack.pop() {
                if let Some(n) = doc.nodes.get(&cur) {
                    stack.extend(n.render_children().iter().cloned());
                }
                dirty_geometry.insert(cur.clone());
                dirty_fragments.insert(cur);
            }
        }
        while let Some(cur) = fragment_stack.pop() {
            if let Some(n) = doc.nodes.get(&cur) {
                fragment_stack.extend(n.render_children().iter().cloned());
            }
            dirty_fragments.insert(cur);
        }
        let prepared = Arc::make_mut(&mut self.prepared);
        for id in &dirty_geometry {
            let previous = prepared.remove(id);
            let mut has_ancestor = false;
            parents.for_each_ancestor(id, |_| has_ancestor = true);
            if has_ancestor {
                self.leaf_root_segments = None;
            } else if let Some(total) = self.leaf_root_segments {
                if let Some(previous) = previous {
                    self.leaf_root_segments = total.checked_sub(previous.segments);
                    self.missing_leaf_roots.insert(id.clone());
                } else if !self.missing_leaf_roots.contains(id) {
                    self.leaf_root_segments = None;
                }
            }
        }
        if self.leaf_root_segments.is_none() {
            self.missing_leaf_roots.clear();
        }
        if self.device_shift.is_some() {
            self.programs.discard_shift_sources();
        }
        self.device_shift = None;
        self.programs.retain_nodes(&dirty_geometry);
        self.fragments.invalidate(&dirty_fragments);
        self.programs.reserve(self.fragments.bytes);
        self.key.0 = revision;
        self.zoom_bounds = None;
        if clear_metadata {
            self.metadata = None;
        }
        self.incomplete = true;
        self.incremental = true;
        self.retained_nodes = self.prepared.len();
    }
    /// Only called after a validated pure-translation edit. The exact camera,
    /// guard, styles and resource lineage are unchanged. Descendants need new
    /// device geometry; ancestors need new aggregate bounds. Other entries and
    /// their exact-crop programs remain immutable.
    pub(crate) fn translated(
        &mut self,
        doc: &Document,
        ids: impl Iterator<Item = String>,
        revision: u64,
        parents: &impl crate::render_index::ParentLookup,
        device_shift: Option<(i32, i32)>,
    ) {
        let mut dirty = std::collections::HashSet::new();
        let mut stack: Vec<String> = ids.collect();
        for id in &stack {
            parents.for_each_ancestor(id, |id| {
                dirty.insert(id.to_owned());
            });
        }
        while let Some(id) = stack.pop() {
            if let Some(n) = doc.nodes.get(&id) {
                stack.extend(n.render_children().iter().cloned());
            }
            dirty.insert(id);
        }
        // The precise dirty set is usually one node and its ancestors. Do not
        // scan every retained node for each pointer-move event. make_mut still
        // preserves any live snapshot reader before the targeted removals.
        let prepared = Arc::make_mut(&mut self.prepared);
        for id in &dirty {
            let previous = prepared.remove(id);
            if let Some(total) = self.leaf_root_segments {
                if let Some(previous) = previous {
                    self.leaf_root_segments = total.checked_sub(previous.segments);
                    self.missing_leaf_roots.insert(id.clone());
                } else if !self.missing_leaf_roots.contains(id) {
                    // Invisible roots can be absent from the prepared map.
                    // An unrecorded change needs the original root walk.
                    self.leaf_root_segments = None;
                }
            }
        }
        if self.leaf_root_segments.is_none() {
            self.missing_leaf_roots.clear();
        }
        if self.device_shift.is_some() {
            self.programs.discard_shift_sources();
        }
        self.device_shift = device_shift.filter(|(dx, dy)| *dx != 0 || *dy != 0);
        // Previous programs can certify one exact shift. They cannot satisfy
        // an ordinary crop-key hit, even if the viewport clips both poses to
        // the same rectangle.
        if self.device_shift.is_some() {
            self.programs.mark_shift_sources(&dirty);
        } else {
            self.programs.retain_nodes(&dirty);
        }
        self.fragments.invalidate(&dirty);
        self.programs.reserve(self.fragments.bytes);
        self.key.0 = revision;
        self.zoom_bounds = None;
        // Rigid translation leaves effect radii, linear transforms and
        // dependency topology unchanged; camera metadata stays valid.
        self.incomplete = true;
        self.incremental = true;
        self.retained_nodes = self.prepared.len();
    }
    fn covers(&self, key: &CameraPrepareKey) -> bool {
        let old = &self.key;
        if old.0 != key.0 || old.1 != key.1 || old.2 != key.2 || old.4 != key.4 || old.5 != key.5 {
            return false;
        }
        let (x, y, w, h) = old.3;
        let (nx, ny, nw, nh) = key.3;
        x <= nx
            && y <= ny
            && i64::from(x) + i64::from(w) >= i64::from(nx) + i64::from(nw)
            && i64::from(y) + i64::from(h) >= i64::from(ny) + i64::from(nh)
    }
}

struct PreparedCrop {
    key: CameraPrepareKey,
    support: Option<std::sync::Weak<crate::world_support::WorldSupport>>,
    geometry: Arc<PreparedGeometry>,
    bytes: usize,
}

/// Keep exact camera variants across zoom levels. Never warp a coverage
/// program into a different sampling lattice. The active entry keeps its
/// existing budget; inactive variants share a separate bounded LRU.
#[derive(Default)]
pub(crate) struct CameraResidency {
    entries: std::collections::VecDeque<(CameraPrepare, usize)>,
    bytes: usize,
    restores: u64,
    evictions: u64,
    program_trims: u64,
    frame_resource_bytes: usize,
    crops: std::collections::VecDeque<PreparedCrop>,
    crop_bytes: usize,
    crop_hits: u64,
}
impl CameraResidency {
    const LIMIT: usize = 64 * 1024 * 1024;
    fn activate(
        &mut self,
        active: &mut Option<CameraPrepare>,
        revision: u64,
        page: &str,
        view: (f64, f64, f64),
        compatible: bool,
        animation: &Option<crate::animation::Sample>,
        window: Rect,
    ) {
        // A changed document/font lineage cannot revive old geometry. The
        // active cache may already have received the precise dirty-node patch.
        self.entries.retain(|(c, _)| c.key.0 == revision);
        self.bytes = self.entries.iter().map(|(_, bytes)| *bytes).sum();
        self.crops.retain(|crop| {
            crop.key.0 == revision
                && crop.key.1 == page
                && crop.key.2 == view
                && crop.key.4 == compatible
                && &crop.key.5 == animation
        });
        self.crop_bytes = self.crops.iter().map(|crop| crop.bytes).sum();
        let covers = |c: &CameraPrepare| {
            let padding = c.metadata.map_or(0, |m| m.padding);
            let guard = window.expand(padding);
            c.covers(&(
                revision,
                page.to_owned(),
                view,
                (guard.x, guard.y, guard.w, guard.h),
                compatible,
                animation.clone(),
            ))
        };
        if active.as_ref().is_some_and(covers) {
            return;
        }
        let found = self.entries.iter().position(|(c, _)| covers(c));
        let next = found.map(|index| {
            let (cache, bytes) = self.entries.remove(index).unwrap();
            self.bytes -= bytes;
            self.restores += 1;
            cache
        });
        if let Some(old) = active.take().filter(|c| c.key.0 == revision) {
            self.retire_camera(old);
        }
        *active = next;
    }
    fn retire_camera(&mut self, mut old: CameraPrepare) {
        let available = Self::LIMIT.saturating_sub(self.frame_resource_bytes);
        let mut bytes = old.retained_bytes();
        let geometry_bytes = bytes - old.programs.bytes - old.fragments.bytes;
        if geometry_bytes > available {
            return;
        }

        // Inactive programs are expendable before camera geometry. Keep the
        // newest camera's programs if trimming an older entry suffices.
        if bytes > available {
            bytes -= old.discard_programs();
            self.program_trims += 1;
        }
        self.trim_programs(available.saturating_sub(bytes));
        if bytes > available.saturating_sub(self.bytes) {
            let removed = old.discard_programs();
            bytes -= removed;
            if removed != 0 {
                self.program_trims += 1;
            }
        }
        while self.crop_bytes > available.saturating_sub(self.bytes).saturating_sub(bytes) {
            if !self.evict_crop() {
                break;
            }
        }
        while self.entries.len() >= 4 || self.bytes + bytes > available {
            let Some((_, removed)) = self.entries.pop_front() else {
                break;
            };
            self.bytes -= removed;
            self.evictions += 1;
        }
        self.bytes += bytes;
        self.entries.push_back((old, bytes));
    }
    fn trim_programs(&mut self, target: usize) {
        for (entry, bytes) in &mut self.entries {
            if self.bytes <= target {
                break;
            }
            let removed = entry.discard_programs();
            if removed == 0 {
                continue;
            }
            *bytes -= removed;
            self.bytes -= removed;
            self.program_trims += 1;
        }
    }
    fn evict_crop(&mut self) -> bool {
        let Some(crop) = self.crops.pop_front() else {
            return false;
        };
        self.crop_bytes -= crop.bytes;
        true
    }

    pub(crate) fn reserve_frame_resources(&mut self, bytes: usize) {
        self.frame_resource_bytes = bytes;
        let available = Self::LIMIT.saturating_sub(bytes);
        while self.crop_bytes > available.saturating_sub(self.bytes) {
            if !self.evict_crop() {
                break;
            }
        }
        self.trim_programs(available);
        while self.bytes > available {
            let Some((_, size)) = self.entries.pop_front() else {
                break;
            };
            self.bytes -= size;
            self.evictions += 1;
        }
    }

    pub(crate) fn retain_zoom_focus(&mut self, before: u64, after: u64) {
        for crop in &mut self.crops {
            if crop.key.0 == before {
                crop.key.0 = after;
            }
        }
    }

    fn crop(
        &mut self,
        key: &CameraPrepareKey,
        support: Option<&Arc<crate::world_support::WorldSupport>>,
    ) -> Option<Arc<PreparedGeometry>> {
        let slot = self.crops.iter().position(|crop| {
            &crop.key == key
                && match (&crop.support, support) {
                    (Some(previous), Some(current)) => previous.as_ptr() == Arc::as_ptr(current),
                    (None, None) => true,
                    _ => false,
                }
        })?;
        let crop = self.crops.remove(slot)?;
        self.crop_hits += 1;
        let geometry = crop.geometry.clone();
        self.crops.push_back(crop);
        Some(geometry)
    }

    fn retain_crop(
        &mut self,
        key: CameraPrepareKey,
        support: Option<&Arc<crate::world_support::WorldSupport>>,
        geometry: Arc<PreparedGeometry>,
    ) {
        // These crops share the existing inactive-camera and frame-resource
        // allowance. Keep room for current packet and world-index owners.
        let available = Self::LIMIT
            .saturating_sub(self.frame_resource_bytes)
            .saturating_sub(self.bytes)
            .min(16 * 1024 * 1024);
        let bytes = prepared_bytes(&geometry) + key.1.capacity() + 256;
        if bytes > available {
            return;
        }
        while self.crops.len() >= 32 || self.crop_bytes > available - bytes {
            if !self.evict_crop() {
                return;
            }
        }
        self.crop_bytes += bytes;
        self.crops.push_back(PreparedCrop {
            key,
            support: support.map(Arc::downgrade),
            geometry,
            bytes,
        });
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
        self.crops.clear();
        self.crop_bytes = 0;
    }

    fn stats(&self) -> serde_json::Value {
        serde_json::json!({"entries":self.entries.len(),"bytes":self.bytes,"restores":self.restores,"evictions":self.evictions,
            "programTrims": self.program_trims,
            "cropHits":self.crop_hits,"cropBytes":self.crop_bytes})
    }
}

/// Camera-independent page predicates, owned by the same immutable revision
/// as world support. Keep the original page traversal semantics, including
/// conservative flags below hidden nodes and raw-child backdrop dependencies.
#[derive(Clone, Copy)]
pub(crate) struct PageProperties {
    backdrops: PageBackdrops,
    foreground_only: bool,
    noise_extra: Option<i32>,
    has_zoom: bool,
    has_gaussian_blur: bool,
}
impl PageProperties {
    #[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
    pub(crate) fn with_cold_ordinary(mut self, count: usize, solid: bool) -> Self {
        // Cold units have no effects, derived children or backdrop reads.
        // Only noise's global raw-node count/paint predicate needs adjustment.
        if let Some(extra) = self.noise_extra {
            self.noise_extra = Some(
                extra.saturating_add(i32::try_from(count.saturating_mul(2)).unwrap_or(i32::MAX)),
            );
            self.foreground_only &= solid;
        }
        self
    }
    pub(crate) fn build(doc: &Document, roots: &[String]) -> Self {
        let mut page_nodes = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut stack = roots.iter().map(String::as_str).collect::<Vec<_>>();
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            if let Some(node) = doc.nodes.get(id) {
                page_nodes.push(node);
                stack.extend(node.render_children().iter().map(String::as_str));
            }
        }
        let noise_extra = page_nodes
            .iter()
            .any(|n| n.effects.iter().any(|e| e.visible && e.kind == "noise"))
            .then(|| {
                let extra = page_nodes.len().saturating_mul(2).saturating_add(
                    page_nodes
                        .iter()
                        .map(|n| n.effects.len())
                        .max()
                        .unwrap_or(0),
                );
                i32::try_from(extra).unwrap_or(i32::MAX)
            });
        let has_gaussian_blur = page_nodes.iter().any(|n| {
            n.effects
                .iter()
                .any(|e| e.visible && e.kind == "gaussian-blur" && e.gradient_blur.is_none())
        });
        Self {
            backdrops: page_backdrops(doc, roots),
            foreground_only: doc.color_management.is_some()
                && page_nodes.iter().all(|n| {
                    let phase_safe = noise_extra.is_none()
                        || n.fills.iter().all(|p| !p.visible || p.kind == "solid")
                            && n.strokes.iter().all(|s| {
                                !crate::individual_stroke::stroke_has_ink(n, s)
                                    || s.paint.kind == "solid"
                            })
                            && n.effects.iter().all(|e| {
                                !e.visible
                                    || e.gradient_blur.is_none()
                                        && (!matches!(e.kind.as_str(), "shadow" | "inner-shadow")
                                            || e.x == 0. && e.y == 0.)
                            });
                    phase_safe
                        && n.effects.iter().all(|e| {
                            !e.visible
                                || (e.kind != "shadow" || e.effective_blend() == "normal")
                                    && matches!(
                                        e.kind.as_str(),
                                        "blur" | "shadow" | "inner-shadow" | "noise"
                                    )
                        })
                }),
            noise_extra,
            has_zoom: crate::zoom_support::has_zoom(doc, roots),
            has_gaussian_blur,
        }
    }
}

/// Trusted whole-page facts retained while geometry consumes a resolved
/// demand projection. No request field can construct this context.
#[derive(Clone)]
pub(crate) struct SourceCompileContext {
    pub(crate) page: String,
    pub(crate) camera: (f64, f64, f64),
    pub(crate) properties: PageProperties,
    pub(crate) padding: i32,
    pub(crate) stage: String,
    pub(crate) stage_children: Arc<Vec<String>>,
    pub(crate) reserved_bytes: usize,
    pub(crate) page_paint_rects: Option<Vec<[f64; 4]>>,
}
#[cfg(not(target_arch = "wasm32"))]
impl PageProperties {
    pub(crate) fn has_zoom(&self) -> bool {
        self.has_zoom
    }
}

#[derive(Clone, Copy)]
struct CameraMetadata {
    padding: i32,
    backdrop_chain: bool,
    foreground_only: bool,
    noise_guard: Option<i32>,
    unmanaged_large_gaussian: Option<bool>,
}

type ProgramShape = (usize, i32, i32, u32, u32, (i32, i32, u32, u32), bool, bool);
type ProgramKey = (String, ProgramShape);

fn canonical_guard_key(
    entry: Option<&crate::geometry_snapshot::Prepared>,
    emission_guard: (i32, i32, u32, u32),
) -> (i32, i32, u32, u32) {
    if let Some(sb) = entry.and_then(|p| p.leaf_guard_bounds)
        && !sb.empty()
        && i64::from(sb.x) >= i64::from(emission_guard.0)
        && i64::from(sb.y) >= i64::from(emission_guard.1)
        && i64::from(sb.x) + i64::from(sb.w)
            <= i64::from(emission_guard.0) + i64::from(emission_guard.2)
        && i64::from(sb.y) + i64::from(sb.h)
            <= i64::from(emission_guard.1) + i64::from(emission_guard.3)
    {
        (0, 0, 0, 0)
    } else {
        emission_guard
    }
}
struct CachedProgram {
    program: crate::area_program::AreaProgram,
    fingerprint: u64,
    phase_contours: Option<Arc<Vec<crate::path::Contour>>>,
}
impl CachedProgram {
    fn new(
        program: crate::area_program::AreaProgram,
        phase_contours: Option<Arc<Vec<crate::path::Contour>>>,
    ) -> Self {
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        program.data.len().hash(&mut hash);
        // On little-endian machines the coverage word stream already has
        // the bytes consumed by write_u32, including signed zero.
        #[cfg(target_endian = "little")]
        hash.write(bytemuck::cast_slice(&program.data));
        #[cfg(target_endian = "big")]
        for value in &program.data {
            value.to_bits().hash(&mut hash);
        }
        Self {
            program,
            fingerprint: hash.finish(),
            phase_contours,
        }
    }
    fn same_phase(&self, contours: &[crate::path::Contour], crop: Rect) -> bool {
        let Some(previous) = &self.phase_contours else {
            return false;
        };
        let (px, py) = (f64::from(self.rect.x), f64::from(self.rect.y));
        let (x, y) = (f64::from(crop.x), f64::from(crop.y));
        previous.len() == contours.len()
            && previous.iter().zip(contours).all(|(a, b)| {
                a.closed == b.closed
                    && a.points.len() == b.points.len()
                    && a.points.iter().zip(&b.points).all(|(p, q)| {
                        (p.x - px).to_bits() == (q.x - x).to_bits()
                            && (p.y - py).to_bits() == (q.y - y).to_bits()
                    })
            })
    }
}
impl std::ops::Deref for CachedProgram {
    type Target = crate::area_program::AreaProgram;
    fn deref(&self) -> &Self::Target {
        &self.program
    }
}
/// Cached hashes only choose a bucket. Equality still checks every float bit,
/// including signed zero and NaNs; identical immutable owners are O(1).
#[derive(Clone)]
struct ProgramIdentity(Arc<CachedProgram>);
impl std::hash::Hash for ProgramIdentity {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        h.write_u64(self.0.fingerprint);
    }
}
impl PartialEq for ProgramIdentity {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
            || self.0.fingerprint == other.0.fingerprint
                && self.0.data.len() == other.0.data.len()
                && self
                    .0
                    .data
                    .iter()
                    .zip(&other.0.data)
                    .all(|(a, b)| a.to_bits() == b.to_bits())
    }
}
impl Eq for ProgramIdentity {}

/// Camera/geometry-revision scoped programs. Keys identify immutable prepared
/// contours and the exact crop/fill rule, never an approximate content hash.
#[derive(Default)]
struct ProgramCache {
    entries: HashMap<String, HashMap<ProgramShape, ProgramEntry>>,
    // Indexed FIFO: deleting a dirty node removes its exact order records in
    // O(log n), without scanning unrelated programs or leaving tombstones.
    order: BTreeMap<u64, ProgramKey>,
    next_order: u64,
    count: usize,
    bytes: usize,
    reserved_bytes: usize,
    hits: u64,
    builds: u64,
    shifts: u64,
    active_guard: (i32, i32, u32, u32),
}
struct ProgramEntry {
    order: u64,
    program: Arc<CachedProgram>,
    shift_source: bool,
}
impl ProgramCache {
    const LIMIT: usize = 32 * 1024 * 1024;
    fn reserve(&mut self, bytes: usize) {
        self.reserved_bytes = bytes;
        while self.bytes > Self::LIMIT.saturating_sub(bytes) {
            let Some((_, (id, shape))) = self.order.pop_first() else {
                break;
            };
            if let Some(entries) = self.entries.get_mut(&id) {
                if let Some(entry) = entries.remove(&shape) {
                    self.bytes -= Self::program_bytes(&id, &entry.program);
                    self.count -= 1;
                }
                if entries.is_empty() {
                    self.entries.remove(&id);
                }
            }
        }
    }
    fn program_bytes(id: &str, program: &CachedProgram) -> usize {
        let phase_bytes = program.phase_contours.as_ref().map_or(0, |contours| {
            contours.capacity() * std::mem::size_of::<crate::path::Contour>()
                + contours
                    .iter()
                    .map(|c| c.points.capacity() * std::mem::size_of::<Point>())
                    .sum::<usize>()
        });
        program.data.len() * 4 + id.len() * 2 + 512 + phase_bytes
    }
    fn retain_nodes(&mut self, dirty: &std::collections::HashSet<String>) {
        for id in dirty {
            if let Some(entries) = self.entries.remove(id) {
                self.count -= entries.len();
                for entry in entries.into_values() {
                    self.bytes -= Self::program_bytes(id, &entry.program);
                    self.order.remove(&entry.order);
                }
            }
        }
    }
    fn len(&self) -> usize {
        self.count
    }
    fn contains(&self, id: &str, shape: &ProgramShape) -> bool {
        self.entries
            .get(id)
            .and_then(|entries| entries.get(shape))
            .is_some_and(|entry| !entry.shift_source)
    }
    fn get(&mut self, id: &str, shape: &ProgramShape) -> Option<Arc<CachedProgram>> {
        let entry = self.entries.get(id)?.get(shape)?;
        if entry.shift_source {
            return None;
        }
        self.hits += 1;
        Some(Arc::clone(&entry.program))
    }
    fn get_shift_source(&self, id: &str, shape: &ProgramShape) -> Option<Arc<CachedProgram>> {
        let entry = self.entries.get(id)?.get(shape)?;
        entry.shift_source.then(|| Arc::clone(&entry.program))
    }
    fn mark_shift_sources(&mut self, dirty: &std::collections::HashSet<String>) {
        for id in dirty {
            if let Some(entries) = self.entries.get_mut(id) {
                for entry in entries.values_mut() {
                    entry.shift_source = true;
                }
            }
        }
    }
    fn discard_shift_sources(&mut self) {
        self.entries.retain(|id, entries| {
            entries.retain(|_, entry| {
                if !entry.shift_source {
                    return true;
                }
                self.order.remove(&entry.order);
                self.bytes -= Self::program_bytes(id, &entry.program);
                self.count -= 1;
                false
            });
            !entries.is_empty()
        });
    }
    fn allocate_order(&mut self) -> u64 {
        if self.next_order == u64::MAX {
            // Preserve live FIFO order on counter exhaustion, rather than
            // wrapping onto an occupied key and losing an eviction record.
            for (index, (_, (id, shape))) in std::mem::take(&mut self.order).into_iter().enumerate()
            {
                let order = index as u64;
                self.entries
                    .get_mut(&id)
                    .unwrap()
                    .get_mut(&shape)
                    .unwrap()
                    .order = order;
                self.order.insert(order, (id, shape));
            }
            self.next_order = self.count as u64;
        }
        let order = self.next_order;
        self.next_order += 1;
        order
    }
    fn insert(&mut self, id: &str, shape: ProgramShape, program: Arc<CachedProgram>) {
        self.store(id, shape, program, true)
    }
    /// `count_build` is false when the words are an integer device shift of a
    /// program this cache already compiled. That is not new scanline work.
    fn store(
        &mut self,
        id: &str,
        shape: ProgramShape,
        program: Arc<CachedProgram>,
        count_build: bool,
    ) {
        if count_build {
            self.builds += 1;
        } else {
            self.shifts += 1;
        }
        let size = Self::program_bytes(id, &program);
        if size > Self::LIMIT.saturating_sub(self.reserved_bytes) {
            return;
        }
        // Replacement is one live entry. Retire its old size/FIFO record
        // before admitting the new version, including at the byte limit.
        if let Some(old) = self
            .entries
            .get_mut(id)
            .and_then(|entries| entries.remove(&shape))
        {
            self.bytes -= Self::program_bytes(id, &old.program);
            self.count -= 1;
            self.order.remove(&old.order);
        }
        while self.bytes + size > Self::LIMIT.saturating_sub(self.reserved_bytes) {
            let Some((_, (old_id, old_shape))) = self.order.pop_first() else {
                break;
            };
            if let Some(entries) = self.entries.get_mut(&old_id) {
                if let Some(old) = entries.remove(&old_shape) {
                    self.bytes -= Self::program_bytes(&old_id, &old.program);
                    self.count -= 1;
                }
                if entries.is_empty() {
                    self.entries.remove(&old_id);
                }
            }
        }
        let order = self.allocate_order();
        self.bytes += size;
        self.count += 1;
        self.order.insert(order, (id.to_owned(), shape));
        self.entries.entry(id.to_owned()).or_default().insert(
            shape,
            ProgramEntry {
                order,
                program,
                shift_source: false,
            },
        );
    }
}

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
struct PoseAreaJob {
    id: String,
    shape: ProgramShape,
    contours: Arc<Vec<crate::path::Contour>>,
    crop: Rect,
    even_odd: bool,
    samples: bool,
}

/// An axis-aligned rectangle's interval words are a pure function of its
/// crop-relative bounds. Curved scanlines are not: translating the absolute
/// sample lattice by a whole device pixel can change intersection bits even
/// when every vertex is an exact integer translation. Those programs are
/// compiled again. Text stays out because glyph masks snap to absolute pixels.
fn reuse_axis_aligned_rectangle(
    programs: &mut ProgramCache,
    doc: &Document,
    id: &str,
    input: ProgramShape,
    contours: &Arc<Vec<crate::path::Contour>>,
    device_shift: Option<(i32, i32)>,
) -> Option<Arc<CachedProgram>> {
    let (dx, dy) = device_shift?;
    if doc.nodes.get(id).is_some_and(|node| node.kind == "text") {
        return None;
    }
    if crate::coverage::rectangle(contours).is_none() {
        return None;
    }
    let mut prior = input;
    prior.1 = prior.1.checked_sub(dx)?;
    prior.2 = prior.2.checked_sub(dy)?;
    let old = programs.get_shift_source(id, &prior)?;
    if old.rect.x != prior.1
        || old.rect.y != prior.2
        || old.rect.w != prior.3
        || old.rect.h != prior.4
    {
        return None;
    }
    let rect = Rect::new(
        old.rect.x.checked_add(dx)?,
        old.rect.y.checked_add(dy)?,
        old.rect.w,
        old.rect.h,
    );
    if !old.same_phase(contours, rect) {
        return None;
    }
    let shifted = Arc::new(CachedProgram::new(
        crate::area_program::AreaProgram {
            rect,
            data: old.data.clone(),
        },
        Some(Arc::clone(contours)),
    ));
    programs.store(id, input, Arc::clone(&shifted), false);
    Some(shifted)
}

/// The clipped-board drag spends most of one core inside `AreaProgram::compile_crop`.
/// These programs are pure functions of contours that geometry preparation already
/// owns. Build the missing ones on the otherwise idle cores, then let the
/// existing single-threaded walk install them in painter order. A miss keeps
/// the original compile; cancellation uses the same shared flag as tile batches.
/// An integer device shift reuses exact rectangles first; the remaining curves
/// still compile here, including while that shift is active.
fn warm_pose_area_programs(
    doc: &Document,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    programs: &mut ProgramCache,
    extent: Rect,
    emission_guard: (i32, i32, u32, u32),
    samples: bool,
    keep_phase: bool,
    device_shift: Option<(i32, i32)>,
    soft_errors: bool,
) -> Result<(), String> {
    let mut jobs = Vec::new();
    for (id, entry) in prepared {
        if entry.support_culled || entry.bounds.empty() {
            continue;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if !node.visible || (soft_errors && node.opacity <= 0.0) {
            continue;
        }
        let limit = entry.bounds.intersect(extent);
        if limit.empty() {
            continue;
        }
        let guard_key = canonical_guard_key(Some(entry), emission_guard);
        let mut push = |slot: usize,
                        bounds: Rect,
                        contours: Arc<Vec<crate::path::Contour>>,
                        even_odd: bool| {
            let Ok(crop) = crate::area_program::clip_bounds(bounds, limit) else {
                return;
            };
            let shape = (
                slot, crop.x, crop.y, crop.w, crop.h, guard_key, even_odd, samples,
            );
            if programs.contains(id, &shape) {
                return;
            }
            if reuse_axis_aligned_rectangle(programs, doc, id, shape, &contours, device_shift)
                .is_some()
            {
                return;
            }
            jobs.push(PoseAreaJob {
                id: id.clone(),
                shape,
                contours,
                crop,
                even_odd,
                samples,
            });
        };
        push(
            0,
            entry.fill_program_bounds,
            Arc::clone(&entry.fill),
            node.kind != "text" && node.fill_even_odd(),
        );
        for (index, stroke) in node.strokes.iter().enumerate() {
            if !crate::individual_stroke::stroke_has_ink(node, stroke) {
                continue;
            }
            let Some(bounds) = entry.stroke_program_bounds.get(index).copied() else {
                continue;
            };
            let Some(contours) = entry.strokes.get(index).cloned() else {
                continue;
            };
            push(index + 1, bounds, contours, false);
        }
    }
    jobs.sort_by(|a, b| a.id.cmp(&b.id).then(a.shape.0.cmp(&b.shape.0)));
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (keep_phase, soft_errors);
        return Ok(());
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let pool = crate::worker_pool::global();
        if jobs.len() < 16 || pool.concurrency() < 2 {
            return Ok(());
        }
        let total = jobs.len();
        let jobs = Arc::new(jobs);
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let results = Arc::new(std::sync::Mutex::new(vec![None; total]));
        let jobs_ref = Arc::clone(&jobs);
        let results_ref = Arc::clone(&results);
        pool.execute_indexed(total, Arc::clone(&cancel), move |index, cancel_flag| {
            let job = &jobs_ref[index];
            let outcome = crate::area_program::AreaProgram::compile_crop(
                &job.contours,
                job.crop,
                job.even_odd,
                job.samples,
            )
            .map(|program| {
                Arc::new(CachedProgram::new(
                    program,
                    keep_phase.then(|| Arc::clone(&job.contours)),
                ))
            });
            if let Err(ref error) = outcome {
                if !soft_errors || error == "PREVIEW_CANCELLED" {
                    cancel_flag.store(true, std::sync::atomic::Ordering::Release);
                }
            }
            if let Ok(mut slot) = results_ref.lock() {
                slot[index] = Some(outcome);
            }
        })?;
        let results = match Arc::try_unwrap(results) {
            Ok(mutex) => mutex
                .into_inner()
                .unwrap_or_else(|error| error.into_inner()),
            Err(shared) => shared
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .drain(..)
                .collect(),
        };
        let mut failure = None;
        for (job, outcome) in jobs.iter().zip(results) {
            match outcome {
                Some(Ok(program)) => programs.insert(&job.id, job.shape, program),
                Some(Err(error)) => {
                    if !soft_errors && failure.is_none() && error != "PREVIEW_CANCELLED" {
                        failure = Some(error);
                    }
                }
                None => {}
            }
        }
        if let Some(error) = failure {
            return Err(error);
        }
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            return Err("PREVIEW_CANCELLED".into());
        }
        Ok(())
    }
}

/// Persistent worker wakeups avoid OS thread spawn/join overhead, allowing
/// parallel root evaluation to amortize down to 256 roots instead of 2048.
const PARALLEL_ROOTS: usize = 256;

/// Page roots are disjoint subtrees, so a whole-frame pass that only reads the
/// document and prepared geometry can split them across the warm worker pool.
/// Each chunk index is written by exactly one worker and the caller folds the
/// chunks in document order, so the result equals the single-threaded fold
/// bit for bit.
fn parallel_root_map<T: Send + 'static, F: Fn(&Document, &str) -> T + Send + Sync + 'static>(
    shared_doc: &crate::renderer::SharedDocument,
    page_index: usize,
    evaluate: F,
) -> Result<Vec<T>, String> {
    let roots = &shared_doc.pages[page_index].children;
    #[cfg(target_arch = "wasm32")]
    {
        return Ok(roots.iter().map(|id| evaluate(shared_doc, id)).collect());
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let pool = crate::worker_pool::global();
        let workers = pool.concurrency();
        if workers < 2 || roots.len() < PARALLEL_ROOTS {
            return Ok(roots.iter().map(|id| evaluate(shared_doc, id)).collect());
        }
        let root_len = roots.len();
        let chunk = root_len.div_ceil(workers * 4).max(1);
        let chunks = root_len.div_ceil(chunk);
        let slots: Arc<std::sync::Mutex<Vec<Option<Vec<T>>>>> =
            Arc::new(std::sync::Mutex::new((0..chunks).map(|_| None).collect()));
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let doc_owned = shared_doc.clone();
        let slots_ref = Arc::clone(&slots);
        let evaluate = Arc::new(evaluate);
        pool.execute_indexed(chunks, Arc::clone(&cancel), move |index, _cancel| {
            let roots = &doc_owned.pages[page_index].children;
            let start = index * chunk;
            let end = (start + chunk).min(roots.len());
            let mut local = Vec::with_capacity(end - start);
            for id in &roots[start..end] {
                local.push(evaluate(&doc_owned, id));
            }
            if let Ok(mut guard) = slots_ref.lock() {
                guard[index] = Some(local);
            }
        })?;
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            return Err("PREVIEW_CANCELLED".into());
        }
        let mut collected = match Arc::try_unwrap(slots) {
            Ok(mutex) => mutex
                .into_inner()
                .unwrap_or_else(|error| error.into_inner()),
            Err(shared) => shared
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .drain(..)
                .collect(),
        };
        let mut result = Vec::with_capacity(root_len);
        for slot in collected.drain(..) {
            let Some(mut values) = slot else {
                return Err("PREVIEW_CANCELLED".into());
            };
            result.append(&mut values);
        }
        Ok(result)
    }
}

#[derive(Clone, Serialize)]
pub struct AnalyticPath {
    pub first: u32,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bands: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuPath {
    /// Whole device pixels proved to have coverage exactly one. Optional
    /// metadata; old consumers can ignore it without changing output.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opaque_rect: Option<Rect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area: Option<AreaPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analytic: Option<AnalyticPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_count: Option<u8>,
    pub rect: Rect,
    pub first: u32,
    pub count: u32,
    pub rule: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analytic_rect: Option<[f64; 4]>,
}
#[derive(Clone, Serialize)]
pub struct AreaPath {
    pub first: u32,
    pub count: u32,
    /// Stable bucket for immutable program bytes; consumers still compare
    /// exact words before reuse, so collisions never establish equivalence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<[u32; 2]>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuPaint {
    #[serde(flatten)]
    pub paint: Paint,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub constant_color: Option<String>,
    pub figma_gradient: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient_plane: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_gradient: Option<crate::fixed_gradient::FixedGradient>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sketch_bitmap_sampling: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sketch_cover_fill_footprint: bool,
    /// Use the measured Sketch RGBA8 gradient source pass.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sketch_gradient: bool,
    /// Inverse homography for a perspective paint. Flat fills omit it, so
    /// existing GPU packets and their affine gradient planes stay unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) paint_projection: Option<crate::spatial::PaintProjection>,
}
impl std::ops::Deref for GpuPaint {
    type Target = Paint;
    fn deref(&self) -> &Paint {
        &self.paint
    }
}
impl GpuPaint {
    fn with_sketch_bitmap_sampling(mut self, allowed: bool) -> Self {
        self.sketch_bitmap_sampling = allowed
            && self
                .image
                .as_deref()
                .is_some_and(|uri| uri.starts_with("data:"));
        self
    }

    fn new(
        doc: &Document,
        paint: &Paint,
        inverse: Transform,
        size: [f64; 2],
        origin: Rect,
        measured: bool,
        color_settings: Option<crate::color::ColorSettings>,
    ) -> Result<Self, String> {
        let resolved_pattern;
        let paint = if paint.kind == "pattern" {
            match crate::renderer::resolve_pattern_paint(doc, paint)? {
                Some(resolved) => {
                    resolved_pattern = resolved;
                    &resolved_pattern
                }
                None => {
                    let mut empty = paint.clone();
                    empty.kind = "solid".into();
                    empty.opacity = 0.0;
                    empty.visible = false;
                    empty.source_node_id = None;
                    empty.tile = None;
                    resolved_pattern = empty;
                    &resolved_pattern
                }
            }
        } else {
            paint
        };
        let gradient_plane = (paint.kind == "linear").then(|| {
            let (s, c) = paint.angle.to_radians().sin_cos();
            let denominator = (c.abs() + s.abs()).max(1e-12);
            let m = inverse.0;
            let local = inverse.point(Point::new(f64::from(origin.x), f64::from(origin.y)));
            [
                (m[0] / size[0] * c + m[1] / size[1] * s) / denominator,
                (m[2] / size[0] * c + m[3] / size[1] * s) / denominator,
                ((local.x / size[0] - 0.5) * c + (local.y / size[1] - 0.5) * s) / denominator + 0.5,
            ]
        });
        let mut canonical = paint.clone();
        canonical.video = None;
        if canonical.kind == "mesh" {
            let scale = (1.0 / inverse.max_scale().max(1e-6)).clamp(0.5, 4.0);
            let mut wf = (size[0].abs() * scale).ceil().clamp(64.0, 2048.0);
            let mut hf = (size[1].abs() * scale).ceil().clamp(64.0, 2048.0);
            const MAX_GPU_MESH_PIXELS: f64 = 2_097_152.0;
            if wf * hf > MAX_GPU_MESH_PIXELS {
                let shrink = (MAX_GPU_MESH_PIXELS / (wf * hf)).sqrt();
                wf = (wf * shrink).floor().max(64.0);
                hf = (hf * shrink).floor().max(64.0);
            }
            let w = wf as u32;
            let h = hf as u32;
            let uri =
                crate::mesh_gradient::rasterize_mesh_png_data_uri(paint, color_settings, w, h)?;
            canonical.kind = "image".into();
            canonical.fit = "stretch".into();
            canonical.transform = None;
            canonical.image = Some(std::sync::Arc::from(uri));
            canonical.mesh = None;
        }
        canonical
            .stops
            .sort_by(|a, b| a.offset.total_cmp(&b.offset));
        Ok(Self {
            constant_color: paint.constant_color().map(str::to_owned),
            figma_gradient: measured && crate::figma_gradient::supported(paint, inverse),
            paint: canonical,
            gradient_plane,
            fixed_gradient: crate::fixed_gradient::FixedGradient::new(
                paint, inverse, size, origin,
            )?,
            sketch_bitmap_sampling: false,
            sketch_cover_fill_footprint: false,
            sketch_gradient: false,
            paint_projection: None,
        })
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuStroke {
    pub path: GpuPath,
    pub paint: GpuPaint,
    pub align: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GaussianRegion {
    pub source: Rect,
    pub output: Rect,
    pub radii: [u32; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub factor: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_output: Option<Rect>,
}
/// Device sigma above the whole-surface cap. Parent scale is included; the
/// check only decides whether an unmanaged tile may use the existing regional
/// plan. It does not widen that plan's 1024 limit.
fn page_has_large_gaussian(doc: &Document, roots: &[String], camera: Transform) -> bool {
    fn walk(doc: &Document, id: &str, parent: Transform) -> bool {
        let Some(n) = doc.nodes.get(id) else {
            return false;
        };
        if !n.visible || n.opacity <= 0. {
            return false;
        }
        let matrix = parent.concat(n.transform);
        let mut scale = None;
        n.effects.iter().any(|e| {
            e.visible
                && e.kind == "gaussian-blur"
                && e.gradient_blur.is_none()
                && e.radius.is_finite()
                && e.radius * *scale.get_or_insert_with(|| matrix.max_scale()) > 512.
        }) || n.children.iter().any(|child| walk(doc, child, matrix))
    }
    roots.iter().any(|id| walk(doc, id, camera))
}
fn gaussian_region_plan(n: &Node, matrix: Transform, output: Rect) -> Option<GaussianRegion> {
    gaussian_region_plan_above(n, matrix, output, 512.)
}
fn gaussian_region_plan_above(
    n: &Node,
    matrix: Transform,
    output: Rect,
    minimum: f64,
) -> Option<GaussianRegion> {
    if !n.render_children().is_empty()
        || n.clip
        || n.mask
        || n.blend != "normal"
        || n.passes_backdrop()
        || crate::individual_stroke::node_has_visible_stroke(n)
        || n.fills.len() != 1
        || !n.fills[0].visible
        || !matches!(n.fills[0].kind.as_str(), "solid" | "image")
        || n.fills[0].blend != "normal"
        || n.effects.iter().filter(|e| e.visible).count() != 1
        || output.empty()
        || output.w > 1024
        || output.h > 1024
    {
        return None;
    }
    let effect = n.effects.iter().find(|e| e.visible)?;
    if effect.kind != "gaussian-blur" || effect.gradient_blur.is_some() {
        return None;
    }
    let sigma = effect.radius * matrix.max_scale();
    if !(minimum..=1024.).contains(&sigma) || sigma == minimum {
        return None;
    }
    let radii = crate::effects::gaussian_box_radii_region(sigma).ok()?;
    let support = radii.iter().sum::<u32>() as i32;
    let source = output.expand(support);
    let first_width = source.w.checked_sub(2 * radii[0])?;
    // The input is produced in bounded strips. The first stored H result and
    // every smaller H/V result retain the original per-surface pixel budget.
    if source.w > 8192
        || source.h > 8192
        || u64::from(first_width) * u64::from(source.h) > 16_777_216
        || [source.x, source.y, source.right(), source.bottom()]
            .iter()
            .any(|v| i64::from(*v).abs() > 1_048_576)
    {
        return None;
    }
    Some(GaussianRegion {
        source,
        output,
        radii,
        factor: None,
        full_output: None,
    })
}
// A separate display recipe. Original authored sigma, full output density and
// exact/export paths remain unchanged. Only a broad, single convex solid source
// may use the reduced effect grid; thin/concave/multi-contour/HDR sources decline.
fn reduced_gaussian_source(
    n: &Node,
    matrix: Transform,
    plan: &GaussianRegion,
    path: &crate::path::Path,
    factor: u32,
) -> Option<(GaussianRegion, Arc<Vec<crate::path::Contour>>)> {
    if !matches!(factor, 2 | 4 | 8) || n.kind == "text" || n.fills.first()?.kind != "solid" {
        return None;
    }
    let color = n.fills.first()?.color.as_bytes();
    if !matches!(color.len(), 4 | 5 | 7 | 9)
        || color[0] != b'#'
        || !color[1..].iter().all(u8::is_ascii_hexdigit)
    {
        return None;
    }
    let f = f64::from(factor);
    let mut reduced_matrix = matrix;
    for value in &mut reduced_matrix.0 {
        *value /= f;
    }
    let contours = path.flatten(reduced_matrix, 0.015625).ok()?;
    if contours.len() != 1 || !contours[0].closed {
        return None;
    }
    let mut points = contours[0].points.clone();
    if points.first() == points.last() {
        points.pop();
    }
    if points.len() < 3 || points.len() > 4096 {
        return None;
    }
    let cross =
        |a: Point, b: Point, c: Point| (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let area = |p: &[Point]| {
        let a = p[0];
        p[1..]
            .windows(2)
            .map(|e| cross(a, e[0], e[1]))
            .sum::<f64>()
            .abs()
            / 2.
    };
    let original_area = area(&points);
    let perimeter = (0..points.len())
        .map(|i| {
            let a = points[i];
            let b = points[(i + 1) % points.len()];
            (a.x - b.x).hypot(a.y - b.y)
        })
        .sum::<f64>();
    if !original_area.is_finite() || !perimeter.is_finite() || original_area / perimeter < 8. {
        return None;
    }
    let mut sorted = points.clone();
    sorted.sort_by(|a, b| a.x.total_cmp(&b.x).then(a.y.total_cmp(&b.y)));
    sorted.dedup();
    let mut hull: Vec<Point> = Vec::new();
    for &p in &sorted {
        while hull.len() >= 2 && cross(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0. {
            hull.pop();
        }
        hull.push(p);
    }
    let lower = hull.len();
    for &p in sorted.iter().rev().skip(1) {
        while hull.len() > lower && cross(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0. {
            hull.pop();
        }
        hull.push(p);
    }
    hull.pop();
    if hull.len() < 3 || (area(&hull) - original_area).abs() > original_area.max(1.) * 1e-9 {
        return None;
    }
    let radii = crate::effects::gaussian_box_radii(
        matrix.max_scale() * n.effects.iter().find(|e| e.visible)?.radius / f,
    )
    .ok()?;
    if radii.iter().any(|r| *r < 32) {
        return None;
    }
    // Two low-grid texels retain every bilinear neighbour during upsampling.
    let o = plan.output;
    let x = o.x.div_euclid(factor as i32) - 2;
    let y = o.y.div_euclid(factor as i32) - 2;
    let right = (f64::from(o.right()) / f).ceil() as i32 + 2;
    let bottom = (f64::from(o.bottom()) / f).ceil() as i32 + 2;
    let output = Rect::new(x, y, (right - x) as u32, (bottom - y) as u32);
    let source = output.expand(radii.iter().sum::<u32>() as i32);
    if source.w > 8192 || source.h > 8192 || source.pixels() > 4_194_304 {
        return None;
    }
    Some((
        GaussianRegion {
            source,
            output,
            radii,
            factor: Some(factor),
            full_output: Some(plan.output),
        },
        Arc::new(contours),
    ))
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuNode {
    /// Native material bridge only. Web effects already carry the adjusted
    /// radius. Preserve the authored device radius for each filtered effect
    /// so native export applies its radius correction exactly once.
    #[cfg(not(target_arch = "wasm32"))]
    #[serde(skip)]
    pub device_layer_blurs: Vec<(usize, crate::effects::DeviceLayerBlur, f64)>,
    /// Geometric right edge, before viewport clipping or integer rounding.
    #[cfg(not(target_arch = "wasm32"))]
    #[serde(skip)]
    pub export_backdrop_right: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analytic_region: Option<analytic_regions::NodeRegion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uniform_inner_shadow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wide_image_gaussian: Option<crate::wide_image_gaussian::Plan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub optical_prefix_next: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gaussian_region: Option<GaussianRegion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_filter_field: Option<source_filter::SourceFilter>,
    /// The entire working rectangle lies inside an opaque, simple fill.
    pub opaque_coverage: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow_paint_alpha: Option<f32>,
    pub passthrough: bool,
    pub backdrop_box: [f64; 4],
    /// Local texel-center limits for a translucent rotated Sketch capture.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotated_backdrop_bounds: Option<[f64; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sketch_backdrop_base: Option<[f32; 4]>,
    /// Complete painter-dependency output demand, not merely the visible crop.
    /// Present only when the regional support certificate was adopted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backdrop_output_box: Option<[f64; 4]>,
    /// Single outer-shadow output demand; absent outside its narrow proof.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow_output_box: Option<[f64; 4]>,
    /// Initial domain of this node's isolated child painter prefix.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children_input_box: Option<[f64; 4]>,
    /// Complete parent target demand after this node has been composited.
    /// Includes demanded pixels outside this node's visible output bounds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_composite_box: Option<[f64; 4]>,
    /// Parent pixels consumed after this node, without changing any source
    /// geometry, material field, filter or backdrop-capture domain.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suffix_box: Option<[f64; 4]>,
    pub id: String,
    pub rect: Rect,
    pub matrix: Transform,
    pub inverse: Transform,
    pub size: [f64; 2],
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub direct_partial_gradient: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sharp_linear_layer: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sketch_zoom_sampling: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sketch_motion_output: Option<Rect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sketch_layer_gaussian: Option<crate::sketch_layer_gaussian::SketchLayerGaussian>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sketch_motion_phase_axis: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub glass_shape: Option<crate::optics::GlassShape>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capture_replay: Option<crate::glass_capture::Replay>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texture_replay: Option<crate::texture_replay::Replay>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint: Option<GpuPaint>,
    /// Every enabled Sketch group/instance tint in fill order. `tint` keeps the
    /// first entry for older packet readers.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub tints: Vec<GpuPaint>,
    pub fill: GpuPath,
    pub fills: Vec<GpuPaint>,
    pub strokes: Vec<GpuStroke>,
    pub children: Vec<String>,
    /// The compositing constraint survives geometry culling. A missing node
    /// with this ID represents an empty mask, not an unmasked container.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask_id: Option<String>,
    pub mask: bool,
    pub mask_type: Option<String>,
    pub clip: bool,
    pub opacity: f64,
    pub blend: String,
    pub effects: Vec<Effect>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuScene {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dense_paint: Option<dense_paint::DensePaint>,
    /// Complete page support, in device coordinates; only for uniform screen backgrounds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_paint_rects: Option<Vec<[f64; 4]>>,
    /// Persisted, deterministic SDR arithmetic; independent of GPU vendor.
    pub software_raster: bool,
    /// Global device-pixel output rectangle. Cropping must not rebase camera
    /// matrices or change intermediate binary32 rounding.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Rect>,
    /// Initial root target domain; independent leaf sources may be wider.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_input_box: Option<[f64; 4]>,
    /// Numeric storage is independent of colour encoding: analytic SDR uses
    /// floating sRGB components, while managed scenes use linear-light floats.
    pub float_compositing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_management: Option<crate::color::ColorSettings>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub colors: BTreeMap<String, [f32; 4]>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub shadow_spread_paths: BTreeMap<String, GpuPath>,
    pub backdrop_samples: bool,
    pub coherent_samples: bool,
    pub integrated_blur: bool,
    pub curves: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolve: Option<crate::preview::Presentation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<crate::preview::Presentation>,
    pub version: u32,
    pub width: u32,
    pub height: u32,
    pub extent: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pose_leaf_ancestors: Option<Vec<(String, Rect)>>,
    pub background: String,
    pub transparent: bool,
    pub grid: bool,
    pub checkerboard: bool,
    pub checkerboard_size: u32,
    pub view: crate::renderer::View,
    pub roots: Vec<String>,
    pub nodes: BTreeMap<String, GpuNode>,
    pub vertices: Vec<f32>,
    #[serde(skip)]
    pub(crate) cached_plan: std::sync::OnceLock<std::sync::Arc<scene_plan::ScenePlan>>,
}
use futureox_design_gpu_packet::frame_wire;
mod analytic_regions;
mod packet;
pub(crate) use packet::FrameSceneContext;
pub use packet::compact_large_scene_packet;
fn halo(n: &Node, m: Transform) -> i32 {
    crate::geometry_snapshot::effect_halo(n, m)
}

/// Per-node sampling/parameter grids store four `f32` values per pixel and are
/// bounded at 64 MiB (`16,777,216` floats = `4,194,304` pixels).
const SAMPLING_FIELD_PIXEL_LIMIT: usize = 4_194_304;

/// Default host working-set, in pixels of `rgba32float`. This does not replace
/// the 16,777,216 single-surface cap: analytic frames keep five active surfaces
/// and coherent four-sample frames keep eight.
fn display_working_set_pixel_limit(profile: crate::fidelity::RasterProfile) -> u64 {
    let surfaces: u64 = if profile == crate::fidelity::RasterProfile::Analytic {
        5
    } else {
        8
    };
    (1024 * 1024 * 1024) / (surfaces * 16)
}

fn page_has_oversized_sampled_paint(
    doc: &Document,
    roots: &[String],
    extent: Rect,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
) -> bool {
    fn visit(
        doc: &Document,
        id: &str,
        extent: Rect,
        prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    ) -> bool {
        let Some(node) = doc.nodes.get(id) else {
            return false;
        };
        if !node.visible || node.opacity <= 0. {
            return false;
        }
        let Some(entry) = prepared.get(id) else {
            return false;
        };
        let clipped = entry.bounds.intersect(extent);
        if clipped.empty() {
            return false;
        }
        let sampled = node.fills.iter().any(|p| p.visible && p.kind != "solid")
            || node
                .tint_paint()
                .is_some_and(|p| p.visible && p.kind != "solid")
            || node
                .strokes
                .iter()
                .any(|s| s.visible && s.paint.visible && s.paint.kind != "solid");
        if sampled && clipped.pixels() > SAMPLING_FIELD_PIXEL_LIMIT {
            return true;
        }
        node.render_children()
            .iter()
            .any(|child| visit(doc, child, extent, prepared))
    }
    roots.iter().any(|id| visit(doc, id, extent, prepared))
}

/// Uniform `viewport.expand(max_halo)` pads every side by the largest blur,
/// even when that blur belongs to a small shape inside the view. Walk visible
/// branches with inherited ancestor/backdrop read demand so the allocated frame
/// covers the viewport plus every intersecting effect's actual support.
fn tight_display_extent(
    doc: &Document,
    roots: &[String],
    viewport: Rect,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
) -> Rect {
    fn visit(
        doc: &Document,
        id: &str,
        demand: Rect,
        prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
        extent: &mut Rect,
    ) {
        let Some(node) = doc.nodes.get(id) else {
            return;
        };
        if !node.visible || node.opacity <= 0. {
            return;
        }
        let Some(entry) = prepared.get(id) else {
            return;
        };
        if entry.bounds.empty() || entry.bounds.intersect(demand).empty() {
            return;
        }
        let own = entry.halo.saturating_add(2);
        if node
            .effects
            .iter()
            .any(|e| e.visible && matches!(e.kind.as_str(), "background-blur" | "glass"))
        {
            let out = backdrop_output_bounds(node, entry).intersect(demand);
            if !out.empty() {
                *extent = extent.union(out.expand(own));
            }
        }
        let support = entry.bounds.checked_intersect(demand.expand(own));
        if node.render_children().is_empty()
            || entry.halo > 0
            || node.mask
            || doc.mask_child(node).is_some()
        {
            if let Some(s) = support
                && !s.empty()
            {
                *extent = extent.union(s);
            }
        }
        let child_demand = if entry.halo > 0 {
            support.unwrap_or(demand)
        } else {
            demand
        };
        if !child_demand.empty() {
            for child in node.render_children() {
                visit(doc, child, child_demand, prepared, extent);
            }
        }
    }
    let mut extent = viewport;
    for id in roots {
        visit(doc, id, viewport, prepared, &mut extent);
    }
    extent
}

/// Source support for a managed analytic glass leaf, in device pixels.
///
/// The ordinary halo also covers distance-field construction and is deliberately
/// retained for arbitrary paths, rotated/sheared transforms, and SDR capture
/// replay. The rounded-box analytic field reads no neighbouring mask pixels.
/// Its only nonlocal colour reads are the finite tent filter followed by the
/// optical ray's bilinear taps. This changes allocation/culling only: the field,
/// filter coefficients, sample phases and colour operations remain unchanged.
fn analytic_glass_halo(n: &Node, m: Transform, region: Rect) -> Option<i32> {
    if !n.children.is_empty()
        || crate::optics::GlassShape::from_node(n).is_none()
        || m.0[1] != 0.
        || m.0[2] != 0.
        || [m.0[0], m.0[3]]
            .iter()
            .any(|s| !s.is_finite() || !(1. / 65536. ..=65536.).contains(&s.abs()))
    {
        return None;
    }
    let mut visible = n.effects.iter().filter(|e| e.visible);
    let effect = visible.next()?;
    if visible.next().is_some() || effect.kind != "glass" {
        return None;
    }
    let glass = effect.glass.as_ref()?;
    let old = halo(n, m);
    let guarded = region.expand(old);
    // Here global pixel centres and their +/- 1 bilinear neighbours remain
    // exactly representable binary32 half-integers. Larger coordinates retain
    // the old bound, including its existing validation/error behaviour.
    if [guarded.x, guarded.y, guarded.right(), guarded.bottom()]
        .iter()
        .any(|v| i64::from(*v).abs() > 1_048_576)
    {
        return None;
    }
    let radius = effect.backdrop_radius() * m.max_scale();
    if !radius.is_finite() || radius > 512. {
        return None;
    }
    // The managed integrated tent has support ceil(radius), not 2*radius.
    // Cover both the binary64 coefficient radius and the uploaded binary32
    // loop radius, rounding outward at the conversion boundary.
    let blur_reach = radius
        .next_up()
        .max(f64::from((radius as f32).next_up()))
        .ceil();
    // geometry.at clamps body to depth*.999; using depth*refraction is an
    // upper bound before that clamp. The rim is only .2 of that bound, and
    // interpolation between them cannot increase it. An axis-aligned matrix
    // scales each normal component by at most the larger diagonal magnitude.
    // Reserve 2^-20 relative slack for binary64 normal/matrix arithmetic, then
    // round every binary32 ray operation outwards. This slack exceeds the
    // combined rounding error of the bounded finite operations in this branch;
    // it is support padding, never a change to the sampled value.
    let device_displacement =
        (glass.depth * glass.refraction * m.0[0].abs().max(m.0[3].abs()) * (1. + 1. / 1_048_576.))
            as f32;
    // Use the same authored-to-rendered conversion as optics::shade and the
    // GPU material uniform. Effect::material_halo has a different conservative
    // coefficient; copying that coefficient here under-bounds inner-bevel rays.
    let dispersion = glass.chromatic_aberration();
    let spectral_factor = (1_f32 + dispersion).next_up();
    let ray = (device_displacement.next_up() * spectral_factor).next_up();
    // All four sample offsets have magnitude <= .375. floor(delta) and its
    // neighbouring texel require one additional pixel beyond ceil(abs(delta)).
    let ray_reach = f64::from((ray + 0.375).next_up()).ceil() + 1.;
    let required = blur_reach + ray_reach;
    if !required.is_finite() || required >= f64::from(old) {
        return None;
    }
    Some(required as i32)
}

/// The existing tree margin adds ancestor support but takes the maximum across
/// siblings. Do not tighten it when another sibling filter/backdrop can feed
/// the glass: such a dependency can require the sum of both supports. Noise is
/// pointwise. Other effect-bearing nodes must lie on the sole backdrop's path.
#[derive(Clone, Copy)]
struct PageBackdrops {
    single_chain: bool,
    active: bool,
}

fn page_backdrops(doc: &Document, roots: &[String]) -> PageBackdrops {
    fn visit(doc: &Document, id: &str, active: &mut bool) -> (usize, bool) {
        let node = &doc.nodes[id];
        if !node.visible || node.opacity <= 0. {
            return (0, true);
        }
        let mut count = node
            .effects
            .iter()
            .filter(|e| e.visible && matches!(e.kind.as_str(), "glass" | "background-blur"))
            .count();
        // Match fidelity::has_backdrop over the same visible, non-transparent
        // raw children. The conservative chain counts even identity effects;
        // sampling must use the first selected, optically active backdrop.
        if count > 0 && !*active {
            *active = node.backdrop_effect().is_some();
        }
        let mut safe = true;
        for id in &node.children {
            let (children, child_safe) = visit(doc, id, active);
            count += children;
            safe &= child_safe;
        }
        if count == 0 && node.effects.iter().any(|e| e.visible && e.kind != "noise") {
            safe = false;
        }
        (count, safe && count <= 1)
    }
    let mut count = 0;
    let mut safe = true;
    let mut active = false;
    for id in roots {
        let (children, child_safe) = visit(doc, id, &mut active);
        count += children;
        safe &= child_safe;
    }
    PageBackdrops {
        single_chain: safe && count == 1,
        active,
    }
}
// Only prove the convex central rectangle of an ordinary rounded box. Using
// the whole effect-expanded working extent preserves backdrop/filter neighbours.
fn opaque_interior(n: &Node, matrix: Transform, extent: Rect) -> bool {
    if !matches!(n.kind.as_str(), "frame" | "rectangle" | "section")
        || n.network.is_some()
        || n.boolean_operation.is_some()
        || n.smoothing != 0.
        || n.opacity != 1.
        || n.blend != "normal"
        || n.mask
        || n.tint_paint().is_some()
        || n.effects.iter().any(|e| e.visible && e.kind != "shadow")
        || n.background_fills()
            .filter(|p| p.visible)
            .any(|p| p.blend != "normal")
    {
        return false;
    }
    let Some(paint) = n.background_fills().find(|p| p.visible) else {
        return false;
    };
    if paint.kind != "solid"
        || paint.opacity != 1.
        || paint.color.len() != 7
        || !paint.color.starts_with('#')
    {
        return false;
    }
    let Ok(inverse) = matrix.inverse() else {
        return false;
    };
    let inset = n.radii.iter().copied().fold(0., f64::max) + 1.;
    [
        (extent.x, extent.y),
        (extent.right(), extent.y),
        (extent.x, extent.bottom()),
        (extent.right(), extent.bottom()),
    ]
    .into_iter()
    .all(|(x, y)| {
        let p = inverse.point(Point::new(f64::from(x), f64::from(y)));
        p.x > inset && p.y > inset && p.x < n.width - inset && p.y < n.height - inset
    })
}
/// Certify an opaque ancestor before pruning its now-occluded outer shadow.
/// Masks, layer opacity/blending and complex frame fills retain the old path.
fn opaque_frame_shadow_candidate(doc: &Document, n: &Node) -> bool {
    if n.kind != "frame"
        || !n.clip
        || n.fills.iter().filter(|p| p.visible).count() != 1
        || !n.effects.iter().any(|e| e.visible && e.kind == "shadow")
        || n.effects.iter().any(|e| e.visible && e.kind != "shadow")
    {
        return false;
    }
    fn normal_branch(doc: &Document, n: &Node) -> bool {
        if !n.visible || n.opacity <= 0. {
            return true;
        }
        n.opacity == 1.
            && n.blend == "normal"
            && !n.mask
            && doc.mask_child(n).is_none()
            && n.fills.iter().all(|p| !p.visible || p.blend == "normal")
            && n.strokes
                .iter()
                .all(|s| !s.visible || s.paint.blend == "normal")
            && n.children
                .iter()
                .all(|id| normal_branch(doc, &doc.nodes[id]))
    }
    normal_branch(doc, n)
}
// Backdrop filters read outside a leaf, but their output is still clipped to
// its shape. Only use this bound in a certified single-backdrop dependency tree.
fn backdrop_output_bounds(n: &Node, p: &crate::geometry_snapshot::Prepared) -> Rect {
    if n.render_children().is_empty()
        && !n.passes_backdrop()
        && n.effects
            .iter()
            .filter(|e| e.visible)
            .all(|e| matches!(e.kind.as_str(), "glass" | "background-blur"))
    {
        p.bounds.expand(-p.halo)
    } else {
        p.bounds
    }
}

// The legacy halo deliberately overestimates all effect families. For an
// isolated managed leaf with one finite tent filter, pixels beyond this tighter
// support are provably transparent. Cull only; do not shrink a retained input,
// change filter coefficients or admit a radius the renderer cannot process.
fn integrated_leaf_output_bounds(n: &Node, p: &crate::geometry_snapshot::Prepared) -> Option<Rect> {
    if !n.render_children().is_empty()
        || !n.strokes.is_empty()
        || n.mask
        || n.clip
        || n.passes_backdrop()
        || n.blend != "normal"
        || n.fills
            .iter()
            .any(|paint| paint.visible && paint.kind != "solid")
    {
        return None;
    }
    let mut effects = n.effects.iter().filter(|e| e.visible);
    let effect = effects.next()?;
    if effects.next().is_some()
        || effect.gradient_blur.is_some()
        || effect.spread != 0.
        || !matches!(effect.kind.as_str(), "blur" | "shadow")
    {
        return None;
    }
    let radius = effect.radius * p.matrix.max_scale();
    let offset = p.matrix.shadow_offset(effect.x, effect.y);
    let dx = offset.x;
    let dy = offset.y;
    // Include uploaded f32 radius/offsets, coverage phase, bilinear neighbours
    // and outward conversion slack. Restricted coordinates retain exact pixel
    // centres and avoid claiming support from rounded large-coordinate math.
    let reach = radius
        .next_up()
        .max(f64::from((radius as f32).next_up()))
        .ceil()
        + dx.abs()
            .max(dy.abs())
            .max(f64::from((dx as f32).abs()))
            .max(f64::from((dy as f32).abs()))
            .ceil()
        + 4.;
    if !reach.is_finite()
        || radius < 0.
        || reach > 1_048_576.
        || [
            p.fill_program_bounds.x,
            p.fill_program_bounds.y,
            p.fill_program_bounds.right(),
            p.fill_program_bounds.bottom(),
        ]
        .iter()
        .any(|v| i64::from(*v).abs() as f64 + reach > 1_048_576.)
    {
        return None;
    }
    Some(p.fill_program_bounds.expand(reach as i32))
}

// Certify only a constant-coverage interior: no flattened edge may enter the
// guarded rectangle. This also recognizes the empty interior of compound
// shapes. The winding rule is exactly the compiler's fill rule.
fn constant_fill_coverage(
    n: &Node,
    p: &crate::geometry_snapshot::Prepared,
    region: Rect,
) -> Option<bool> {
    constant_contours(&p.fill, n.kind != "text" && n.fill_even_odd(), region)
}
fn constant_contours(
    contours: &[crate::path::Contour],
    even_odd: bool,
    region: Rect,
) -> Option<bool> {
    if contours.is_empty()
        || [region.x, region.y, region.right(), region.bottom()]
            .iter()
            .any(|v| i64::from(*v).abs() > 1_048_576)
    {
        return None;
    }
    let r = region.expand(2);
    for contour in contours {
        if !contour.closed {
            return None;
        }
        for (i, a) in contour.points.iter().enumerate() {
            let b = contour.points[(i + 1) % contour.points.len()];
            if !a.finite() || !b.finite() {
                return None;
            }
            if a.x.min(b.x) <= f64::from(r.right())
                && a.x.max(b.x) >= f64::from(r.x)
                && a.y.min(b.y) <= f64::from(r.bottom())
                && a.y.max(b.y) >= f64::from(r.y)
            {
                // The AABB of a long diagonal frequently intersects an
                // isometric tile although the whole guarded tile is strictly
                // on one side of the actual edge. Keep a full pixel of slack.
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                let slack = dx.abs() + dy.abs() + 1.;
                let sides = [
                    (r.x, r.y),
                    (r.right(), r.y),
                    (r.right(), r.bottom()),
                    (r.x, r.bottom()),
                ]
                .map(|(x, y)| dx * (f64::from(y) - a.y) - dy * (f64::from(x) - a.x));
                if !sides.iter().all(|s| *s > slack) && !sides.iter().all(|s| *s < -slack) {
                    return None;
                }
            }
        }
    }
    let winding = crate::path::winding(
        Point::new(
            f64::from(r.x) + f64::from(r.w) / 2.,
            f64::from(r.y) + f64::from(r.h) / 2.,
        ),
        contours,
    );
    Some(if even_odd {
        winding % 2 != 0
    } else {
        winding != 0
    })
}

/// A closed fill has binary area coverage if every boundary near the crop
/// lies on a device-pixel edge. This includes a transition from one fully
/// covered row to an empty row, which is not a constant-coverage crop.
fn pixel_aligned_fill(contours: &[crate::path::Contour], region: Rect) -> bool {
    let guarded = region.expand(2);
    if contours.is_empty()
        || [guarded.x, guarded.y, guarded.right(), guarded.bottom()]
            .iter()
            .any(|&v| i64::from(v).abs() > 1_048_576)
    {
        return false;
    }
    contours.iter().all(|contour| {
        contour.closed
            && contour.points.len() >= 3
            && contour.points.iter().enumerate().all(|(i, a)| {
                let b = contour.points[(i + 1) % contour.points.len()];
                if !a.finite() || !b.finite() {
                    return false;
                }
                a.x.max(b.x) < f64::from(guarded.x)
                    || a.x.min(b.x) > f64::from(guarded.right())
                    || a.y.max(b.y) < f64::from(guarded.y)
                    || a.y.min(b.y) > f64::from(guarded.bottom())
                    || (a.x == b.x && a.x.fract() == 0.)
                    || (a.y == b.y && a.y.fract() == 0.)
                    || a == &b
            })
    })
}

/// Prove empty source support or an identity filter over the complete
/// dependency neighbourhood. Colour, sharp strokes and the original
/// effect remain authored; only this tile can use the proof.
fn source_filter_constant(
    n: &Node,
    p: &crate::geometry_snapshot::Prepared,
    region: Rect,
) -> Option<bool> {
    if p.support_culled
        || !n.render_children().is_empty()
        || n.mask
        || n.clip
        || n.blend != "normal"
        || n.passes_backdrop()
    {
        return None;
    }
    let mut effects = n.effects.iter().filter(|e| e.visible);
    let fx = effects.next()?;
    if !effects.all(|e| {
        e.kind == "inner-shadow"
            && fx.kind == "inner-shadow"
            && e.gradient_blur.is_none()
            && e.spread == 0.
    }) || fx.gradient_blur.is_some()
        || fx.spread != 0.
        || !matches!(
            fx.kind.as_str(),
            "blur" | "gaussian-blur" | "inner-shadow" | "shadow"
        )
    {
        return None;
    }
    let support = region.expand(halo(n, p.matrix).saturating_add(3));
    let mut fills = n.fills.iter().filter(|f| f.visible && f.opacity > 0.);
    let fill = fills.next();
    if fills.next().is_some() || fill.is_some_and(|f| f.blend != "normal") {
        return None;
    }
    let inside = if fill.is_some() {
        constant_fill_coverage(n, p, support)
    } else {
        Some(false)
    };
    let solid_alpha = |color: &str| {
        crate::color::parse(color, crate::color::ColorSpace::Srgb)
            .is_ok_and(|(_, rgb, a)| a == 1. && rgb.iter().all(|v| (0. ..=1.).contains(v)))
    };
    if matches!(fx.kind.as_str(), "inner-shadow" | "shadow")
        && n.opacity == 1.
        && inside == Some(true)
        && n.strokes
            .iter()
            .all(|s| !s.visible || s.paint.blend == "normal")
        && fill.is_some_and(|f| {
            f.opacity == 1.
                && (f.kind == "solid" && solid_alpha(&f.color)
                    || f.kind == "linear"
                        && !f.stops.is_empty()
                        && f.stops.iter().all(|s| solid_alpha(&s.color)))
        })
    {
        return Some(true);
    }
    let stroke_free = n.strokes.iter().enumerate().all(|(i, s)| {
        !crate::individual_stroke::stroke_has_ink(n, s)
            || !s.paint.visible
            || p.strokes.get(i).is_some_and(|c| {
                c.is_empty() || constant_contours(c, false, support) == Some(false)
            })
    });
    if stroke_free && inside == Some(false) {
        return Some(false);
    }
    if stroke_free
        && inside == Some(true)
        && matches!(fx.kind.as_str(), "blur" | "gaussian-blur")
        && fill.is_some_and(|f| f.kind == "solid" && solid_alpha(&f.color))
    {
        return Some(true);
    }
    None
}

fn constant_gaussian(
    n: &Node,
    p: &crate::geometry_snapshot::Prepared,
    region: Rect,
) -> Option<bool> {
    // An opaque hex solid cannot introduce subnormal/undefined authored color
    // arithmetic. The full six-pass source (plus the coverage oracle's own
    // two-pixel guard) must contain no path boundary, including holes.
    let plan = gaussian_region_plan(n, p.matrix, region)?;
    let fill = &n.fills[0];
    if fill.kind != "solid"
        || fill.opacity != 1.
        || fill.color.len() != 7
        || !fill.color.starts_with('#')
    {
        return None;
    }
    constant_fill_coverage(n, p, plan.source)
}

fn irrelevant_backdrop(
    n: &Node,
    p: &crate::geometry_snapshot::Prepared,
    region: Rect,
    coherent: bool,
    analytic_edges: bool,
) -> bool {
    if !n.render_children().is_empty()
        || n.passes_backdrop()
        || n.opacity != 1.
        || n.blend != "normal"
        || n.mask
        || n.effects
            .iter()
            .any(|e| e.visible && e.kind != "background-blur")
        || n.fills
            .iter()
            .any(|paint| paint.visible && paint.blend != "normal")
        || n.strokes
            .iter()
            .any(|stroke| stroke.visible && stroke.paint.blend != "normal")
    {
        return false;
    }
    let opaque_fill = n.fills.iter().any(|paint| {
        paint.visible
            && paint.kind == "solid"
            && paint.opacity == 1.
            && paint.color.len() == 7
            && paint.color.starts_with('#')
    });
    // Coherent path coverage is binary in each sample plane. An opaque fill
    // replaces every covered backdrop sample, including AA boundary samples;
    // uncovered samples have zero backdrop coverage. Keep continuous-area
    // and large-coordinate sampling on the guarded interior proof below.
    if coherent
        && opaque_fill
        && [region.x, region.y, region.right(), region.bottom()]
            .iter()
            .all(|v| i64::from(*v).abs() <= 1_048_576)
    {
        return true;
    }
    match constant_fill_coverage(n, p, region) {
        Some(false) => true,
        Some(true) => opaque_fill,
        // A backdrop is masked by this same fill. At coverage zero it is
        // masked out, at coverage one the opaque normal paint replaces it.
        None => {
            analytic_edges
                && opaque_fill
                && n.effects.iter().any(|fx| {
                    fx.visible
                        && fx.kind == "background-blur"
                        && fx.blur_radius() * p.matrix.max_scale() >= 512.
                })
                && pixel_aligned_fill(&p.fill, region)
        }
    }
}

// A backdrop elsewhere on the page does not make a foreground-only crop read
// its siblings. Prove this for the actual dependency region, including every
// ancestor's filter support, before using the existing branch-local compiler.
// Keep arbitrary materials, passthrough effects and intersecting backdrops on
// the conservative path. The prepared guard already covers these dependencies.
fn foreground_region_supported(
    doc: &Document,
    id: &str,
    region: Rect,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    coherent: bool,
    gaussian_region: bool,
    large_gaussian: bool,
    soft_fields: bool,
    analytic_edges: bool,
) -> bool {
    let n = &doc.nodes[id];
    let Some(p) = prepared.get(id) else {
        return true;
    };
    if !n.visible || n.opacity <= 0. || backdrop_output_bounds(n, p).intersect(region).empty() {
        return true;
    }
    if irrelevant_backdrop(n, p, region, coherent, analytic_edges) {
        return true;
    }
    if large_gaussian && source_filter_constant(n, p, region).is_some()
        || soft_fields
            && (source_filter::eligible(n, p.matrix, region)
                || source_filter::group_supported(doc, n, p.matrix, region))
    {
        return true;
    }
    let gaussian_supported = gaussian_region
        && n.effects
            .iter()
            .filter(|e| e.visible && e.kind == "gaussian-blur")
            .all(|e| {
                // Gaussian is also a foreground convolution. Keep its full existing
                // three-box support on this node, rather than every ancestor/sibling.
                // This admission changes neither the kernel nor its supported radius.
                let sigma = e.radius * p.matrix.max_scale();
                sigma.is_finite()
                    && ((0. ..=512.).contains(&sigma)
                        || large_gaussian && gaussian_region_plan(n, p.matrix, region).is_some())
                    && [region.x, region.y, region.right(), region.bottom()]
                        .iter()
                        .all(|v| {
                            i64::from(*v).abs() + i64::from(halo(n, p.matrix)) + 2 <= 1_048_576
                        })
            });
    if n.effects.iter().any(|e| e.visible && !crate::fidelity::sketch_gaussian_identity(doc, n, e) &&
        (!(matches!(e.kind.as_str(), "blur" | "shadow" | "inner-shadow") ||
            // Colour controls transform just this foreground texel. They do
            // not make a neighbouring layer's shadow a full-scene capture.
            soft_fields && (e.kind=="color-controls" ||
                // The motion kernel reads only this foreground and needs its
                // complete pass support before a regional paint is admissible.
                e.kind=="motion-blur" && e.gradient_blur.is_none() && n.render_children().is_empty() &&
                [region.x,region.y,region.right(),region.bottom()].iter().all(|v|
                    i64::from(*v).abs()+i64::from(crate::geometry_snapshot::effect_read_halo(doc,n,p.matrix))+2 <= 1_048_576)) ||
            e.kind=="gaussian-blur" && gaussian_supported) || n.passes_backdrop())) {
        return false;
    }
    let source = region
        .expand(crate::geometry_snapshot::effect_read_halo(doc, n, p.matrix).saturating_add(2));
    n.render_children().iter().all(|child| {
        foreground_region_supported(
            doc,
            child,
            source,
            prepared,
            coherent,
            gaussian_region,
            large_gaussian,
            soft_fields,
            analytic_edges,
        )
    })
}

/// A bounded dependency certificate for managed, ordinary tent filters and
/// isolated integer-offset outer shadows in coherent integrated profiles.
///
/// The tree's maximum halo is not a dependency graph: a backdrop consumes the
/// *preceding* siblings, which may themselves be blurred. Walk painter order
/// backwards, propagating a backdrop's input rectangle to that earlier prefix.
/// Foreground isolation instead expands its own source rectangle without
/// making unrelated earlier siblings provide that source. All demanded source
/// rectangles contribute to the shared allocation; no filter, tap, sample or
/// authored value is changed.
///
/// Unsupported materials/masks retain the conservative compiler. Prepared
/// geometry can have been culled outside its guard, so the complete dependency
/// rectangle must remain inside that guard before this proof may be used.
struct PainterSupport {
    extent: Rect,
    backdrop_outputs: HashMap<String, Rect>,
    shadow_outputs: HashMap<String, Rect>,
    stages: Option<PainterStages>,
}
struct PainterStages {
    root_input: Rect,
    node_regions: HashMap<String, Rect>,
    children_inputs: HashMap<String, Rect>,
    post_composites: HashMap<String, Rect>,
    backdrop_inputs: HashMap<String, Rect>,
}
fn device_box(r: Rect) -> [f64; 4] {
    [
        f64::from(r.x),
        f64::from(r.y),
        f64::from(r.w),
        f64::from(r.h),
    ]
}

/// Every mode26 capture pixel samples four integer neighbours, even when one
/// bilinear weight is zero. In the separately checked exact phase domain,
/// p=o+i+.5 and q=(p-S)-.5 give global loads floor(o)+i and floor(o)+i+1.
/// Preserve the logical capture box; only narrow the earlier painter demand.
fn backdrop_capture_reads(previous_prefix: Rect, capture: [f64; 4]) -> Option<Rect> {
    if previous_prefix.empty()
        || [
            previous_prefix.x,
            previous_prefix.y,
            previous_prefix.right(),
            previous_prefix.bottom(),
        ]
        .iter()
        .any(|v| i64::from(*v).abs() > 1_048_576)
    {
        return None;
    }
    for axis in 0..2 {
        if !capture[axis].is_finite()
            || capture[axis].abs() > 1_048_576.
            || !capture[axis + 2].is_finite()
            || capture[axis + 2].fract() != 0.
            || !(1. ..=8192.).contains(&capture[axis + 2])
        {
            return None;
        }
    }
    let reads = Rect::new(
        capture[0].floor() as i32,
        capture[1].floor() as i32,
        capture[2] as u32 + 1,
        capture[3] as u32 + 1,
    )
    .expand(2);
    if [reads.x, reads.y, reads.right(), reads.bottom()]
        .iter()
        .any(|v| i64::from(*v).abs() > 1_048_576)
    {
        return None;
    }
    Some(previous_prefix.intersect(reads))
}

#[cfg(test)]
mod painter_capture_read_tests {
    use super::*;

    #[test]
    fn real_117_logical_box_is_not_charged_as_the_complete_read_domain() {
        let logical = Rect::new(-1182, -222, 2428, 2428);
        let capture = [-1182.8828125, 964.162109375, 2429., 1242.];
        let reads = backdrop_capture_reads(logical, capture).unwrap();
        assert_eq!(reads, Rect::new(-1182, 962, 2428, 1244));
        assert_eq!(
            Rect::new(-2, 958, 68, 68).union(reads),
            Rect::new(-1182, 958, 2428, 1248)
        );
        assert!(reads.pixels() < logical.pixels());
    }

    #[test]
    fn every_old_bilinear_load_including_zero_weight_neighbours_stays_available() {
        let logical = Rect::new(-14, -11, 45, 39);
        let demand = Rect::new(-18, 3, 60, 12);
        let old = logical.union(demand);
        for x in [-16., -13.875, -13. + 1. / 512., 0., 17.5] {
            for y in [-14., -10.75, -9. + 1. / 512., 3.5, 21.] {
                let capture = [x, y, 19., 13.];
                let tight = demand.union(backdrop_capture_reads(logical, capture).unwrap());
                for j in 0..13 {
                    for i in 0..19 {
                        // Literal mode26/smp binary32 addressing at a sample
                        // centre. Integer phases still read base+1 at weight 0.
                        let px = x as f32 + (i as f32 + 0.5);
                        let py = y as f32 + (j as f32 + 0.5);
                        let bx = ((px - old.x as f32) - 0.5).floor() as i32 + old.x;
                        let by = ((py - old.y as f32) - 0.5).floor() as i32 + old.y;
                        for dy in [0, 1] {
                            for dx in [0, 1] {
                                if old.index(bx + dx, by + dy).is_some() {
                                    assert!(
                                        tight.index(bx + dx, by + dy).is_some(),
                                        "capture={capture:?}, load={:?}",
                                        (bx + dx, by + dy)
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn invalid_metadata_never_creates_a_read_certificate() {
        let logical = Rect::new(-16, -16, 64, 64);
        for capture in [
            [f64::NAN, 0., 4., 4.],
            [0., f64::INFINITY, 4., 4.],
            [0., 0., 0., 4.],
            [0., 0., 4.25, 4.],
            [0., 0., 8193., 4.],
            [1048575., 0., 4., 4.],
            [-1048576., 0., 4., 4.],
        ] {
            assert!(
                backdrop_capture_reads(logical, capture).is_none(),
                "{capture:?}"
            );
        }
        assert!(backdrop_capture_reads(Rect::default(), [0., 0., 4., 4.]).is_none());
        assert!(
            backdrop_capture_reads(logical, [100., 100., 4., 4.])
                .unwrap()
                .empty()
        );
    }

    #[test]
    fn a_later_consumer_cannot_revoke_the_original_prefixs_edge_neighbours() {
        let logical = Rect::new(0, 0, 10, 8);
        let previous_post = Rect::new(-5, 0, 25, 8);
        let current_demand = Rect::new(5, 0, 1, 8);
        let capture = [-0.125, 0.125, 10., 6.];
        let previous_prefix = previous_post.union(logical);
        let reads = backdrop_capture_reads(previous_prefix, capture).unwrap();
        let next_prefix = current_demand.union(reads);
        assert!(previous_prefix.index(-1, 0).is_some());
        assert!(next_prefix.index(-1, 0).is_some());
        let incomplete = current_demand.union(backdrop_capture_reads(logical, capture).unwrap());
        assert!(
            incomplete.index(-1, 0).is_none(),
            "a BI-only proof is not a general multi-consumer domain proof"
        );
    }

    #[test]
    fn original_two_dimensional_hull_corners_are_part_of_the_capture_source_domain() {
        let logical = Rect::new(0, 0, 10, 10);
        let previous_post = Rect::new(-5, -5, 25, 25);
        let current_demand = Rect::new(5, 5, 1, 1);
        let capture = [-0.125, 8.5, 2., 2.];
        let previous_prefix = previous_post.union(logical);
        let next_prefix =
            current_demand.union(backdrop_capture_reads(previous_prefix, capture).unwrap());
        // Domain model, not a claim that this exact rectangle plan occurs in
        // an authored leaf: the proof no longer needs that hidden premise.
        assert!(previous_prefix.index(-1, 10).is_some());
        assert!(next_prefix.index(-1, 10).is_some());
        assert!(
            current_demand
                .union(backdrop_capture_reads(logical, capture).unwrap())
                .index(-1, 10)
                .is_none()
        );
    }

    #[test]
    fn zero_weight_neighbours_with_nonfinite_values_cannot_be_omitted() {
        let previous_prefix = Rect::new(-2, -2, 8, 8);
        let capture = [0., 0., 1., 1.];
        let reads = backdrop_capture_reads(previous_prefix, capture).unwrap();
        let mut values = vec![1_f32; previous_prefix.pixels()];
        values[previous_prefix.index(1, 0).unwrap()] = f32::INFINITY;
        assert!((values[previous_prefix.index(1, 0).unwrap()] * 0.).is_nan());
        assert!(
            reads.index(1, 0).is_some(),
            "base+1 is an actual textureLoad even at zero bilinear weight"
        );
        assert!(reads.index(1, 1).is_some());
    }
}

/// Sufficient binary32 addressing domain for a cropped ordinary backdrop.
/// This is deliberately narrower than the general coordinate budget. Having
/// equal mathematical fractional origins is insufficient: q=p-origin can
/// cross a binary32 exponent boundary and change its bilinear fraction.
fn backdrop_phase_fraction_bits(origin: f64) -> Option<u32> {
    if !origin.is_finite() {
        return None;
    }
    let single = origin as f32;
    if f64::from(single).to_bits() != origin.to_bits() {
        return None;
    }
    let bits = single.to_bits() & 0x7fff_ffff;
    if bits == 0 {
        return Some(0);
    }
    let exponent = ((bits >> 23) & 255) as i32;
    if exponent == 255 {
        return None;
    }
    let significand = (bits & 0x7f_ffff) | if exponent == 0 { 0 } else { 0x80_0000 };
    let power = if exponent == 0 { -149 } else { exponent - 150 };
    // origin = significand * 2^power. Cancelling its integer low bits gives
    // the exact dyadic fractional grid, without scaling a float or rounding
    // a purported integer. Subnormal phases may be arbitrarily fine and will
    // fail the finite local-domain bound below.
    Some((-power - significand.trailing_zeros() as i32).max(0) as u32)
}

fn backdrop_sample_phase_supported(
    legacy_capture: [f64; 4],
    planned_capture: [f64; 4],
    legacy_extent: Rect,
    planned_extent: Rect,
    radius: f64,
) -> bool {
    if !radius.is_finite() || !(0. ..=16384.).contains(&radius) {
        return false;
    }
    // Retain the old 1/512, |value|<2^15 admission as the widest baseline.
    // A finer exact origin needs a correspondingly smaller domain: every
    // integer multiple of 2^-k with |value|<2^(24-k) is exactly binary32.
    // The common grid includes half-pixel centres (k>=9 already includes .5).
    let mut fraction_bits = 9_u32;
    for capture in [legacy_capture, planned_capture] {
        for origin in &capture[..2] {
            let Some(bits) = backdrop_phase_fraction_bits(*origin) else {
                return false;
            };
            fraction_bits = fraction_bits.max(bits);
        }
    }
    let Some(domain_bits) = 24_u32.checked_sub(fraction_bits) else {
        return false;
    };
    let limit = f64::from(1_u32 << domain_bits);
    for r in [legacy_extent, planned_extent] {
        if r.empty()
            || r.w > 8192
            || r.h > 8192
            || [r.x, r.y, r.right(), r.bottom()]
                .iter()
                .any(|v| i64::from(*v).abs() > 1_048_576)
        {
            return false;
        }
    }
    let reach = if radius == 0. {
        0.
    } else {
        radius
            .next_up()
            .max(f64::from((radius as f32).next_up()))
            .ceil()
    };
    // Integer source/target rectangles lie in these allocation bounds. All
    // relevant local q, its tent taps and bilinear neighbours then stay inside
    // the chosen exact grid domain. Coarse phases never gain a wider budget.
    let joined = legacy_extent.union(planned_extent);
    if f64::from(joined.w.max(joined.h)) + 2. * reach + 4. >= limit {
        return false;
    }
    for axis in 0..2 {
        let old = legacy_capture[axis];
        let new = planned_capture[axis];
        if !(new - old).is_finite() || (new - old).fract() != 0. {
            return false;
        }
        for capture in [legacy_capture, planned_capture] {
            let origin = capture[axis];
            let size = capture[axis + 2];
            if !size.is_finite() || size.fract() != 0. || !(1. ..=8192.).contains(&size) {
                return false;
            }
            // Include global capture generation, p +/- integer tent taps,
            // clamp endpoints, and base+1. Every intermediate is on the same
            // 2^-k grid and strictly below 2^(24-k), so these additions and
            // subtractions are exact f32 rather than different rounded phases.
            let first = origin - reach - 2.;
            let last = origin + size + reach + 2.;
            let source_ends = if axis == 0 {
                [joined.x, joined.right()]
            } else {
                [joined.y, joined.bottom()]
            };
            // Do not assume a container's own fill/capture lies inside its
            // child source union. Bound each local subtraction explicitly,
            // including q-.5 and the neighbouring address reconstruction.
            if [first, last].iter().any(|point| {
                source_ends
                    .iter()
                    .any(|source| (*point - f64::from(*source)).abs() + 2. >= limit)
            }) {
                return false;
            }
            if first <= -limit
                || last >= limit
                || [origin, origin + size, origin + 0.5, origin + size - 0.5]
                    .iter()
                    .any(|value| f64::from(*value as f32).to_bits() != value.to_bits())
            {
                return false;
            }
        }
    }
    true
}

fn painter_backdrop_phases_supported(
    doc: &Document,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    legacy_extent: Rect,
    support: &PainterSupport,
) -> bool {
    // Integer-offset outer shadows have no fractional backdrop sampler. Do
    // not impose the separate 32K backdrop domain on their existing proof.
    support.backdrop_outputs.keys().all(|id| {
        let Some(n) = doc.nodes.get(id) else {
            return false;
        };
        let Some(p) = prepared.get(id) else {
            return false;
        };
        let Some(bounds) = p.fill_bounds else {
            return false;
        };
        let Some(fx) = n.backdrop_effect() else {
            return false;
        };
        if fx.kind != "background-blur" {
            return false;
        }
        let planned = support
            .stages
            .as_ref()
            .and_then(|s| s.backdrop_inputs.get(id))
            .copied()
            .unwrap_or(support.extent);
        if fx.sketch_backdrop {
            return crate::coverage::backdrop_box(Some(bounds), legacy_extent)
                == crate::coverage::backdrop_box(Some(bounds), planned);
        }
        backdrop_sample_phase_supported(
            crate::coverage::backdrop_box(Some(bounds), legacy_extent),
            crate::coverage::backdrop_box(Some(bounds), planned),
            legacy_extent,
            support.extent,
            fx.backdrop_radius() * p.matrix.max_scale(),
        )
    })
}

#[cfg(test)]
mod painter_backdrop_phase_tests {
    use super::*;
    fn ordinary() -> ([f64; 4], [f64; 4], Rect, Rect) {
        (
            [0.125, 0.25, 128., 128.],
            [31.125, 31.25, 97., 97.],
            Rect::new(-10, -10, 180, 180),
            Rect::new(0, 0, 150, 150),
        )
    }
    #[test]
    fn real_117_coarse_capture_phase_keeps_both_complete_tent_supports() {
        assert!(backdrop_sample_phase_supported(
            [-2355.8828125, 964.162109375, 4775., 2415.],
            [-1182.8828125, 964.162109375, 2429., 1242.],
            Rect::new(-2355, -1395, 4774, 4774),
            Rect::new(-1797, -837, 3658, 3658),
            18.39398384094238 * 64.,
        ));
    }
    #[test]
    fn exact_binary32_phase_bits_do_not_round_or_scale_authored_origins() {
        for (origin, bits) in [
            (0., 0),
            (-0., 0),
            (-17., 0),
            (0.5, 1),
            (1. / 512., 9),
            (1. / 1024., 10),
            (978.0810546875, 10),
            (-1178.44140625, 8),
            (1. / 65536., 16),
        ] {
            assert_eq!(backdrop_phase_fraction_bits(origin), Some(bits));
        }
        assert_eq!(
            backdrop_phase_fraction_bits(f64::from(f32::from_bits(1))),
            Some(149)
        );
        for origin in [0.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(backdrop_phase_fraction_bits(origin).is_none());
        }
    }
    #[test]
    fn real_117_zoom32_phase_uses_a_stricter_1024_grid_domain() {
        let old: [f64; 4] = [-1178.44140625, 978.0810546875, 2421., 1216.];
        let new: [f64; 4] = [-592.44140625, 978.0810546875, 1249., 630.];
        assert_ne!((old[1] * 512.).fract(), 0.);
        assert_eq!((old[1] * 1024.).fract(), 0.);
        assert!(backdrop_sample_phase_supported(
            old,
            new,
            Rect::new(-1178, -218, 2420, 2420),
            Rect::new(-920, 40, 1904, 1904),
            18.39398384094238 * 32.
        ));
    }
    #[test]
    fn finer_grids_tighten_global_taps_clamps_and_source_local_ranges() {
        for bits in [10, 11, 12, 16] {
            let limit = f64::from(1_u32 << (24 - bits));
            let fraction = 1. / f64::from(1_u32 << bits);
            let origin = limit - 18. + fraction;
            let a = Rect::new(limit as i32 - 30, 0, 20, 32);
            let b = Rect::new(limit as i32 - 29, 0, 19, 32);
            assert!(backdrop_sample_phase_supported(
                [origin, 0., 10., 16.],
                [origin + 1., 0., 9., 16.],
                a,
                b,
                4.25
            ));
            assert!(!backdrop_sample_phase_supported(
                [origin, 0., 10., 16.],
                [origin + 1., 0., 9., 16.],
                a,
                b,
                5.
            ));
            let negative = -limit + 7. + fraction;
            let a = Rect::new(-limit as i32 + 1, 0, 20, 32);
            let b = Rect::new(-limit as i32 + 2, 0, 19, 32);
            assert!(backdrop_sample_phase_supported(
                [negative, 0., 10., 16.],
                [negative + 1., 0., 9., 16.],
                a,
                b,
                4.25
            ));
            assert!(!backdrop_sample_phase_supported(
                [negative, 0., 10., 16.],
                [negative + 1., 0., 9., 16.],
                a,
                b,
                5.
            ));
            let source = Rect::new(-limit as i32, 0, 32, 32);
            assert!(
                !backdrop_sample_phase_supported(
                    [fraction, 0., 16., 16.],
                    [fraction + 1., 0., 15., 16.],
                    source,
                    b,
                    3.25
                ),
                "an exact global origin does not prove a distant source subtraction"
            );
        }
        assert!(!backdrop_sample_phase_supported(
            [1. / 2048., 0., 128., 64.],
            [31. + 1. / 2048., 0., 97., 64.],
            Rect::new(0, 0, 10000, 64),
            Rect::new(0, 0, 150, 64),
            3.25
        ));
        assert!(!backdrop_sample_phase_supported(
            [f64::from(f32::from_bits(1)), 0., 16., 16.],
            [f64::from(f32::from_bits(1)), 0., 16., 16.],
            Rect::new(0, 0, 32, 32),
            Rect::new(0, 0, 32, 32),
            1.
        ));
    }
    #[test]
    fn finer_admitted_phases_preserve_literal_binary32_bilinear_addresses() {
        for bits in [10, 11, 12] {
            let fraction = 1. / f64::from(1_u32 << bits);
            for origin in [-127, -31, 0, 64, 1024] {
                let old = f64::from(origin) + fraction;
                let new = old + 31.;
                assert!(backdrop_sample_phase_supported(
                    [old, old, 128., 128.],
                    [new, new, 97., 97.],
                    Rect::new(origin - 10, origin - 10, 180, 180),
                    Rect::new(origin, origin, 150, 150),
                    3.25
                ));
                for pixel in origin + 40..origin + 90 {
                    let p = pixel as f32 + 0.5;
                    let a = (p - old as f32) - 0.5;
                    let b = (p - new as f32) - 0.5;
                    assert_eq!((a - a.floor()).to_bits(), (b - b.floor()).to_bits());
                    assert_eq!(
                        (a.floor() + old as f32 + 0.5).to_bits(),
                        (b.floor() + new as f32 + 0.5).to_bits()
                    );
                }
                for pixel in 0..64 {
                    let a = old as f32 + (pixel as f32 + 31.5);
                    let b = new as f32 + (pixel as f32 + 0.5);
                    assert_eq!(a.to_bits(), b.to_bits());
                    let qa = (a - (origin - 10) as f32) - 0.5;
                    let qb = (b - origin as f32) - 0.5;
                    assert_eq!((qa - qa.floor()).to_bits(), (qb - qb.floor()).to_bits());
                }
            }
        }
    }
    #[test]
    fn a_512_grid_alone_does_not_authorize_crossing_global_f32_exponents() {
        let raw = 65535.00390625_f64;
        let cropped = raw + 5.;
        assert_eq!((raw * 512.).fract(), 0.);
        assert_eq!((cropped * 512.).fract(), 0.);
        assert_eq!(f64::from(raw as f32), raw);
        assert_ne!(f64::from(cropped as f32), cropped);
        assert!(!backdrop_sample_phase_supported(
            [raw, 0., 64., 64.],
            [cropped, 0., 59., 64.],
            Rect::new(65530, 0, 100, 100),
            Rect::new(65540, 0, 90, 90),
            1.,
        ));
        let (old, mut new, a, b) = ordinary();
        new[0] = 31. + 1. / 1024.;
        assert!(!backdrop_sample_phase_supported(old, new, a, b, 4.25));
    }
    #[test]
    fn complete_outer_taps_and_bilinear_neighbours_stay_inside_the_exact_grid_domain() {
        let a = Rect::new(32740, 0, 20, 64);
        let b = Rect::new(32741, 0, 19, 64);
        let old = [32750., 0., 10., 64.];
        let new = [32751., 0., 9., 64.];
        assert!(backdrop_sample_phase_supported(old, new, a, b, 4.25));
        // Outward loop-bound conversion at radius five reserves its next tap;
        // the right neighbour then reaches 2^15 and must reject.
        assert!(!backdrop_sample_phase_supported(old, new, a, b, 5.));
        assert!(!backdrop_sample_phase_supported(
            old,
            new,
            a,
            b,
            5.000000000000001
        ));
        assert!(backdrop_sample_phase_supported(
            [-32760., 0., 10., 64.],
            [-32759., 0., 9., 64.],
            Rect::new(-32760, 0, 20, 64),
            Rect::new(-32759, 0, 19, 64),
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            [-32760., 0., 10., 64.],
            [-32759., 0., 9., 64.],
            Rect::new(-32760, 0, 20, 64),
            Rect::new(-32759, 0, 19, 64),
            5.
        ));
    }
    #[test]
    fn source_dimensions_union_and_invalid_metadata_do_not_escape_the_phase_domain() {
        let (old, new, a, b) = ordinary();
        assert!(backdrop_sample_phase_supported(
            old,
            new,
            Rect::new(0, 0, 8192, 64),
            b,
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            old,
            new,
            Rect::new(0, 0, 8193, 64),
            b,
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            [0., 0., 8193., 64.],
            new,
            a,
            b,
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            old,
            new,
            Rect::new(-16000, 0, 8192, 64),
            Rect::new(16000, 0, 8192, 64),
            4.25
        ));
        assert!(
            !backdrop_sample_phase_supported(
                old,
                new,
                Rect::new(-1_000_000, 0, 180, 180),
                Rect::new(-999969, 0, 150, 150),
                4.25
            ),
            "small source span does not bound a distant capture's local q"
        );
        for radius in [f64::NAN, f64::INFINITY, -1.] {
            assert!(!backdrop_sample_phase_supported(old, new, a, b, radius));
        }
        let mut invalid = new;
        invalid[2] = 63.5;
        assert!(!backdrop_sample_phase_supported(old, invalid, a, b, 4.25));
    }
    #[test]
    fn fine_rotated_phase_changes_the_same_global_bilinear_weight_after_integer_crop() {
        let old = -9.189306259155273_f32;
        let new = 26.810693740844727_f32;
        let q_old = (47.5_f32 - old) - 0.5;
        let q_new = (47.5_f32 - new) - 0.5;
        assert_ne!(
            (q_old - q_old.floor()).to_bits(),
            (q_new - q_new.floor()).to_bits()
        );
        assert!(!backdrop_sample_phase_supported(
            [f64::from(old), 11.749897003173828, 190., 158.],
            [f64::from(new), 18.749897003173828, 105., 98.],
            Rect::new(-32, -32, 232, 209),
            Rect::new(15, 7, 128, 121),
            15.640625,
        ));
    }
    #[test]
    fn admitted_coarse_phases_preserve_capture_and_expand_addressing() {
        for origin in [-16000, -127, 0, 1024, 16000] {
            for fraction in [0., 1. / 512., 0.1171875, 0.162109375, 0.5] {
                let old = f64::from(origin) + fraction;
                let new = old + 31.;
                assert!(backdrop_sample_phase_supported(
                    [old, old, 128., 128.],
                    [new, new, 97., 97.],
                    Rect::new(origin - 10, origin - 10, 180, 180),
                    Rect::new(origin, origin, 150, 150),
                    3.25
                ));
                for pixel in origin + 40..origin + 90 {
                    let p = pixel as f32 + 0.5;
                    let a = (p - old as f32) - 0.5;
                    let b = (p - new as f32) - 0.5;
                    assert_eq!((a - a.floor()).to_bits(), (b - b.floor()).to_bits());
                    assert_eq!(
                        (a.floor() + old as f32 + 0.5).to_bits(),
                        (b.floor() + new as f32 + 0.5).to_bits()
                    );
                }
                for pixel in 0..64 {
                    let a = old as f32 + (pixel as f32 + 31.5);
                    let b = new as f32 + (pixel as f32 + 0.5);
                    assert_eq!(a.to_bits(), b.to_bits());
                    let qa = (a - (origin - 10) as f32) - 0.5;
                    let qb = (b - origin as f32) - 0.5;
                    assert_eq!((qa - qa.floor()).to_bits(), (qb - qb.floor()).to_bits());
                }
            }
        }
    }
}

fn painter_support_extent(
    doc: &Document,
    roots: &[String],
    output: Rect,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    prepare_guard: Rect,
    coherent: bool,
    capture_stages: Option<&PainterStages>,
) -> Option<PainterSupport> {
    fn bounded(r: Rect) -> bool {
        !r.empty()
            && [r.x, r.y, r.right(), r.bottom()]
                .iter()
                .all(|v| i64::from(*v).abs() <= 1_048_576)
    }
    fn contains(outer: Rect, inner: Rect) -> bool {
        outer.intersect(inner) == inner
    }
    fn reach(radius: f64) -> Option<i32> {
        if !radius.is_finite() || radius < 0. || radius > 16_384. {
            return None;
        }
        if radius == 0. {
            return Some(0);
        }
        // The rational kernel uses binary64 while the shader's loop bound is
        // binary32. Preserve both outer fractional taps and the fractional
        // backdrop-box capture's two bilinear neighbours.
        Some(
            radius
                .next_up()
                .max(f64::from((radius as f32).next_up()))
                .ceil() as i32
                + 2,
        )
    }
    struct Walk<'a> {
        doc: &'a Document,
        prepared: &'a HashMap<String, crate::geometry_snapshot::Prepared>,
        extent: Rect,
        backdrop_outputs: HashMap<String, Rect>,
        shadow_outputs: HashMap<String, Rect>,
        managed: bool,
        stage_safe: bool,
        node_regions: HashMap<String, Rect>,
        children_inputs: HashMap<String, Rect>,
        post_composites: HashMap<String, Rect>,
        backdrop_inputs: HashMap<String, Rect>,
        capture_stages: Option<&'a PainterStages>,
    }
    impl Walk<'_> {
        fn include(&mut self, r: Rect) -> Option<()> {
            if !bounded(r) {
                return None;
            }
            self.extent = self.extent.union(r);
            Some(())
        }
        fn bundle(&mut self, ids: &[String], mut demand: Rect) -> Option<Rect> {
            for id in ids.iter().rev() {
                let n = &self.doc.nodes[id];
                if !n.visible || n.opacity <= 0. {
                    continue;
                }
                // Missing entries are allowed only for invisible nodes. An
                // incomplete camera cache cannot establish non-contribution.
                let p = self.prepared.get(id)?;
                let relevant = backdrop_output_bounds(n, p).intersect(demand);
                if relevant.empty() {
                    continue;
                }
                if n.mask
                    || self.doc.mask_child(n).is_some()
                    || n.blend != "normal"
                    || n.fills.iter().any(|paint| {
                        paint.visible
                            && (paint.blend != "normal"
                                || !matches!(paint.kind.as_str(), "solid" | "image"))
                    })
                    || n.strokes.iter().any(|stroke| {
                        crate::individual_stroke::stroke_has_ink(n, stroke)
                            && (stroke.paint.blend != "normal"
                                || !matches!(stroke.paint.kind.as_str(), "solid" | "image"))
                    })
                    || n.effects.iter().any(|e| {
                        e.visible
                            && (e.gradient_blur.is_some()
                                || !matches!(
                                    e.kind.as_str(),
                                    "blur" | "background-blur" | "shadow"
                                )
                                || !self.managed && e.kind != "shadow")
                    })
                {
                    return None;
                }
                // These rectangles describe the complete painter prefix and
                // suffix, not just this node's intersection with the suffix.
                self.post_composites.insert(id.clone(), demand);
                // An effect-bearing container also needs its own pre-effect
                // paint domain. Retain phase-one allocation until that third
                // stage and its material phases have a separate proof.
                if !n.render_children().is_empty() && n.effects.iter().any(|e| e.visible) {
                    self.stage_safe = false;
                }
                let scale = p.matrix.max_scale();
                if !scale.is_finite() || !(1. / 65536. ..=65536.).contains(&scale) {
                    return None;
                }
                if let Some(shadow) = n.effects.iter().find(|e| e.visible && e.kind == "shadow") {
                    // A zero-spread, isolated outer shadow only reads source
                    // alpha. Outside the leaf's unfiltered geometry it is
                    // exactly zero. Keep the shifted blurred-alpha samples
                    // as well as every nonzero contributing source pixel;
                    // avoid a symmetric halo that also allocates known-zero
                    // rows beyond a large source's edge.
                    if n.knock_out_outer_shadow(shadow)
                        || shadow.effective_blend() != "normal"
                        || !n.render_children().is_empty()
                        || n.clip
                        || shadow.spread != 0.
                        || n.effects.iter().filter(|e| e.visible).count() != 1
                    {
                        return None;
                    }
                    let m = p.matrix.0;
                    let dx = m[0] * shadow.x + m[2] * shadow.y;
                    let dy = m[1] * shadow.x + m[3] * shadow.y;
                    if [dx, dy].iter().any(|v| {
                        !v.is_finite()
                            || v.fract() != 0.
                            || f64::from(*v as f32) != *v
                            || v.abs() > 1_048_576.
                    }) {
                        return None;
                    }
                    let shifted = Rect::new(
                        relevant.x - dx as i32,
                        relevant.y - dy as i32,
                        relevant.w,
                        relevant.h,
                    )
                    .expand(2);
                    self.include(shifted)?;
                    let source = shifted
                        .expand(reach(shadow.radius * scale)?)
                        .intersect(p.bounds.expand(-p.halo));
                    if !source.empty() {
                        self.include(source)?;
                    }
                    self.shadow_outputs.insert(id.clone(), relevant);
                    self.node_regions.insert(
                        id.clone(),
                        if source.empty() {
                            relevant.union(shifted)
                        } else {
                            relevant.union(shifted).union(source)
                        },
                    );
                    continue;
                }
                let mut source = relevant;
                // Foreground effects run after the node's fills/children and
                // backdrop. Sum their supports before walking that content.
                for fx in n
                    .effects
                    .iter()
                    .rev()
                    .filter(|e| e.visible && e.kind == "blur")
                {
                    source = source.expand(reach(fx.blur_radius() * scale)?);
                    self.include(source)?;
                }
                let content = self.bundle(n.render_children(), source)?;
                self.include(content)?;
                self.node_regions.insert(id.clone(), content);
                if !n.render_children().is_empty() {
                    self.children_inputs.insert(id.clone(), content);
                }
                if let Some(fx) = n.backdrop_effect() {
                    // The renderer captures the current target before fills
                    // and children. A later child backdrop can require this
                    // base throughout its own enlarged prefix rectangle.
                    // Phase four freezes phase three's logical capture limit.
                    // A later backdrop may narrow this node's new demand, but
                    // must not thereby move/re-size this earlier capture.
                    let backdrop = match self.capture_stages {
                        Some(stages) => *stages.backdrop_inputs.get(id)?,
                        None if fx.sketch_backdrop => p.fill_program_bounds,
                        None => content.expand(reach(fx.backdrop_radius() * scale)?),
                    };
                    self.backdrop_outputs.insert(id.clone(), content);
                    self.backdrop_inputs.insert(id.clone(), backdrop);
                    let reads = if let Some(stages) = self.capture_stages {
                        // Freeze the old physical RECTANGULAR prefix, not a
                        // set union of logical demands. Later backdrops may
                        // have narrowed this walk's current demand; the old
                        // post domain can still own real edge/corner loads.
                        let previous_prefix = stages.post_composites.get(id)?.union(backdrop);
                        backdrop_capture_reads(
                            previous_prefix,
                            crate::coverage::backdrop_box(p.fill_bounds, backdrop),
                        )?
                    } else {
                        backdrop
                    };
                    if !reads.empty() {
                        self.include(reads)?;
                    }
                    // Retain every previous consumer, including neighbours
                    // outside this logical box but inside the old demand.
                    demand = demand.union(reads);
                }
            }
            Some(demand)
        }
    }
    let managed = doc.color_management.is_some();
    // Unmanaged analytic rendering uses three Gaussian boxes. Its support
    // differs from the integrated tent, so this certificate cannot apply.
    if !managed && !coherent || !bounded(output) {
        return None;
    }
    let guarded = output.expand(2);
    if !bounded(guarded) {
        return None;
    }
    let mut walk = Walk {
        doc,
        prepared,
        extent: guarded,
        backdrop_outputs: HashMap::new(),
        shadow_outputs: HashMap::new(),
        managed,
        stage_safe: true,
        node_regions: HashMap::new(),
        children_inputs: HashMap::new(),
        post_composites: HashMap::new(),
        backdrop_inputs: HashMap::new(),
        capture_stages,
    };
    let prefix = walk.bundle(roots, guarded)?;
    walk.include(prefix)?;
    if capture_stages.is_some() && !walk.stage_safe {
        return None;
    }
    contains(prepare_guard, walk.extent).then_some(PainterSupport {
        extent: walk.extent,
        backdrop_outputs: walk.backdrop_outputs,
        shadow_outputs: walk.shadow_outputs,
        stages: walk.stage_safe.then_some(PainterStages {
            root_input: prefix,
            node_regions: walk.node_regions,
            children_inputs: walk.children_inputs,
            post_composites: walk.post_composites,
            backdrop_inputs: walk.backdrop_inputs,
        }),
    })
}

/// Admit one prepared geometry window. Capture-read planning may narrow an
/// already proved phase-three certificate, but a failed refinement keeps that
/// certificate instead of mixing the two plans.
fn admit_painter_support(
    doc: &Document,
    roots: &[String],
    viewport: Rect,
    prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
    guard: Rect,
    legacy_extent: Rect,
    coherent: bool,
    capture_reads: bool,
) -> Option<PainterSupport> {
    let phase_three = painter_support_extent(doc, roots, viewport, prepared, guard, coherent, None)
        .filter(|support| painter_backdrop_phases_supported(doc, prepared, legacy_extent, support));
    phase_three.map(|previous| {
        if !capture_reads {
            return previous;
        }
        let Some(stages) = previous.stages.as_ref() else {
            return previous;
        };
        painter_support_extent(
            doc,
            roots,
            viewport,
            prepared,
            guard,
            coherent,
            Some(stages),
        )
        .filter(|support| {
            support.stages.is_some()
                && painter_backdrop_phases_supported(doc, prepared, legacy_extent, support)
        })
        .unwrap_or(previous)
    })
}

struct Compiler<'a> {
    doc: &'a Document,
    fonts: &'a Fonts,
    paths: &'a mut HashMap<String, crate::path::SharedPaths>,
    extent: Rect,
    prepared: Arc<HashMap<String, crate::geometry_snapshot::Prepared>>,
    compatible: bool,
    profile: crate::fidelity::RasterProfile,
    interactive_effects: bool,
    large_packet: bool,
    gaussian_regions: bool,
    gaussian_reduction: u32,
    source_filter_fields: bool,
    prune_backdrop_output: bool,
    backdrop_outputs: HashMap<String, Rect>,
    shadow_outputs: HashMap<String, Rect>,
    stages: Option<PainterStages>,
    analytic_regions: Option<HashMap<String, analytic_regions::NodeRegion>>,
    wide_image_gaussians: HashMap<String, crate::wide_image_gaussian::Plan>,
    analytic_foreground_tile: bool,
    uniform_shadow_tiles: bool,
    canonical_tile_demand: Option<CanonicalTileDemand>,
    cull_empty_gaussian: bool,
    curves: Vec<f32>,
    area_paths: HashMap<ProgramIdentity, AreaPath>,
    /// First addresses in append order, built only by fragment-producing compiles.
    fragment_programs: Vec<(u32, Arc<CachedProgram>)>,
    fragment_rebindings: Vec<AreaPath>,
    /// Integer device translation that maps programs retained from the
    /// previous pose onto this pose's crop. Cleared for every other compile.
    device_shift: Option<(i32, i32)>,
    keep_program_phase: bool,
    fragments: fragments::FragmentCache,
    fragment_targets: std::collections::HashSet<String>,
    compiled_order: Vec<String>,
    programs: ProgramCache,
    shadow_spread_paths: BTreeMap<String, GpuPath>,
    nodes: BTreeMap<String, GpuNode>,
    vertices: Vec<f32>,
}
#[derive(Clone, Copy)]
struct CanonicalTileDemand {
    bounds: Rect,
    parts: Option<[Rect; 2]>,
}

impl CanonicalTileDemand {
    fn misses(self, paint: Rect) -> bool {
        self.bounds.intersect(paint).empty()
            || self
                .parts
                .is_some_and(|parts| parts.iter().all(|part| part.intersect(paint).empty()))
    }
}

impl Compiler<'_> {
    /// Reuse an axis-aligned rectangle when this pose is an integer device
    /// translation of the cached crop. Curved programs are compiled again.
    fn shifted_program(
        &mut self,
        id: &str,
        input: ProgramShape,
        contours: &Arc<Vec<crate::path::Contour>>,
    ) -> Option<Arc<CachedProgram>> {
        reuse_axis_aligned_rectangle(
            &mut self.programs,
            self.doc,
            id,
            input,
            contours,
            self.device_shift,
        )
    }
    fn area_path(
        &mut self,
        contours: &[crate::path::Contour],
        slot: (&str, usize),
        limit: Rect,
        even_odd: bool,
        bounds: Option<Rect>,
        phase_contours: Option<&Arc<Vec<crate::path::Contour>>>,
    ) -> Result<GpuPath, String> {
        // Two larger limits which expose the same path pixels generate the
        // identical interval program. Key the actual compiler crop, so moving
        // a neighbouring effect's extent does not invalidate this path.
        let crop = match bounds {
            Some(b) => crate::area_program::clip_bounds(b, limit)?,
            None => crate::area_program::clipped_rect(contours, limit)?,
        };
        let guard_key = canonical_guard_key(self.prepared.get(slot.0), self.programs.active_guard);
        let input = (
            slot.1,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            guard_key,
            even_odd,
            self.compatible,
        );
        let program = if let Some(program) = self.programs.get(slot.0, &input) {
            program
        } else if let Some(program) =
            phase_contours.and_then(|phase| self.shifted_program(slot.0, input, phase))
        {
            program
        } else {
            let compiled = match crate::area_program::AreaProgram::compile_crop(
                contours,
                crop,
                even_odd,
                self.compatible,
            ) {
                Ok(program) => program,
                // Interactive display only. A path whose eight-row analytic
                // interval program is over budget still fits the same
                // four-correlated-sample program the export profile uses.
                // Exports and exact full-frame HDR readbacks keep failing closed.
                Err(error)
                    if !self.compatible
                        && !self.profile.is_export()
                        && (self.doc.color_management.is_none()
                            || self.interactive_effects
                            || self.analytic_foreground_tile)
                        && error == "Analytic scanline interval budget exceeded" =>
                {
                    crate::area_program::AreaProgram::compile_crop(contours, crop, even_odd, true)?
                }
                Err(error) => return Err(error),
            };
            let phase = phase_contours.filter(|_| self.keep_program_phase).cloned();
            let program = Arc::new(CachedProgram::new(compiled, phase));
            self.programs.insert(slot.0, input, Arc::clone(&program));
            program
        };
        let area = self.install_program(Arc::clone(&program))?;
        Ok(GpuPath {
            opaque_rect: crate::coverage::rectangle(contours)
                .and_then(|b| {
                    let left = b[0].max(f64::from(program.rect.x)).ceil();
                    let top = b[1].max(f64::from(program.rect.y)).ceil();
                    let right = b[2].min(f64::from(program.rect.right())).floor();
                    let bottom = b[3].min(f64::from(program.rect.bottom())).floor();
                    (right > left && bottom > top).then(|| {
                        Rect::new(
                            left as i32,
                            top as i32,
                            (right - left) as u32,
                            (bottom - top) as u32,
                        )
                    })
                })
                .or_else(|| {
                    if !self.source_filter_fields || program.rect.empty() {
                        return None;
                    }
                    for r in [program.rect, program.rect.intersect(self.extent)] {
                        if !r.empty() && constant_contours(contours, even_odd, r) == Some(true) {
                            return Some(r);
                        }
                    }
                    None
                }),
            area: Some(area),
            analytic: None,
            analytic_rect: None,
            sample_count: None,
            rect: if program.rect.empty() {
                Rect::new(limit.x, limit.y, 1, 1)
            } else {
                program.rect
            },
            first: 0,
            count: if program.rect.empty() { 0 } else { 3 },
            rule: if even_odd { "evenodd" } else { "nonzero" }.into(),
        })
    }
    fn install_program(&mut self, program: Arc<CachedProgram>) -> Result<AreaPath, String> {
        let key = ProgramIdentity(Arc::clone(&program));
        let area = if let Some(area) = self.area_paths.get(&key) {
            area.clone()
        } else {
            // A path remains bounded by AreaProgram's 8 MiB admission. A
            // transient whole-viewport scene can contain many such small
            // paths: give their aggregate a separate 32 MiB ceiling, below
            // WebGPU's baseline storage-buffer binding limit. This does not
            // relax per-path scanline work or exact/export scene admission.
            let scene_limit = if self.large_packet {
                8_000_000
            } else {
                crate::area_program::MAX_FLOATS
            };
            if self.curves.len() + program.data.len() > scene_limit {
                return Err("GPU analytic interval program budget exceeded".into());
            }
            let area = AreaPath {
                first: (self.curves.len() / 4) as u32,
                count: (program.data.len() / 4) as u32,
                fingerprint: Some([
                    program.fingerprint as u32,
                    (program.fingerprint >> 32) as u32,
                ]),
            };
            self.curves.extend_from_slice(&program.data);
            if !self.fragment_targets.is_empty() {
                self.fragment_programs.push((area.first, program));
            }
            self.area_paths.insert(key, area.clone());
            area
        };
        Ok(area)
    }
    fn compile_node(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
    ) -> Result<Rect, String> {
        crate::render_cancellation::checkpoint()?;
        let n = &self.doc.nodes[id];
        let geometric = inherited_outline || n.mask && n.mask_type.as_deref() == Some("outline");
        let outline = n.outline_mask_node(inherited_outline);
        let n = outline.as_ref().unwrap_or(n);
        if !n.visible {
            return Ok(Rect::default());
        }
        let analytic_region = if let Some(regions) = &self.analytic_regions {
            let Some(region) = regions.get(id) else {
                return Ok(Rect::default());
            };
            Some(region.clone())
        } else {
            None
        };
        let staged_region = if let Some(stages) = &self.stages {
            let Some(region) = stages.node_regions.get(id) else {
                // The reverse painter proof did not demand this node in any
                // prefix. Wider independent leaf allocations must not revive it.
                return Ok(Rect::default());
            };
            Some(*region)
        } else {
            None
        };
        // Keep the immutable owner alive independently of the mutable compiler.
        // Borrowing one entry avoids cloning both per-node stroke vectors.
        let prepared_owner = Arc::clone(&self.prepared);
        let prepared = prepared_owner.get(id);
        if prepared.is_some_and(|p| p.support_culled) {
            return Ok(Rect::default());
        }
        if !geometric
            && requested.is_none()
            && n.kind == "group"
            && !n.clip
            && n.effects.iter().all(|e| !e.visible)
            && let (Some(demand), Some(p)) = (self.canonical_tile_demand, prepared)
            && p.subtree_cullable
        {
            // The compositor would skip this whole group on its original
            // aggregate rectangle. Its descendants need no repair packet.
            let rect = p.bounds.intersect(self.extent);
            if demand.misses(rect) {
                return Ok(rect);
            }
        }
        if requested.is_some_and(|region| {
            prepared.is_some_and(|p| backdrop_output_bounds(n, p).intersect(region).empty())
        }) {
            return Ok(Rect::default());
        }
        if self.doc.color_management.is_some()
            && self.profile == crate::fidelity::RasterProfile::FigmaSubpixel
            && requested.is_some_and(|region| {
                prepared.is_some_and(|p| {
                    integrated_leaf_output_bounds(n, p)
                        .is_some_and(|bounds| bounds.intersect(region).empty())
                })
            })
        {
            return Ok(Rect::default());
        }
        let matrix = prepared
            .as_ref()
            .map_or_else(|| parent.concat(n.transform), |p| p.matrix);
        let scale = matrix.max_scale();
        if !scale.is_finite() || matrix.0.iter().any(|v| v.abs() > 1e12) {
            return Err("GPU transform exceeds precision budget".into());
        }
        // In foreground-only regional scenes each effect needs its own input
        // neighbourhood, not a halo on every ancestor and sibling surface.
        // Keep integer/global coordinates and the full filter support. Two
        // extra texels cover pointwise bilinear neighbours at crop boundaries.
        // A managed integrated tent reads ceil(radius) neighbours, including
        // its last fractional tap. The general 2*radius halo also covers other
        // effects and remains unchanged for those paths. Limit this reduction
        // to foreground blur leaves with no other sampling stages.
        let omit_backdrop = requested.is_some_and(|region| {
            prepared.is_some_and(|p| {
                irrelevant_backdrop(
                    n,
                    p,
                    region,
                    self.compatible && !self.interactive_effects,
                    self.analytic_foreground_tile,
                )
            })
        });
        let filter_constant = if self.gaussian_regions {
            requested.and_then(|region| {
                prepared.and_then(|p| {
                    source_filter_constant(n, p, region).or_else(|| constant_gaussian(n, p, region))
                })
            })
        } else {
            None
        };
        if filter_constant == Some(false) {
            return Ok(Rect::default());
        }
        // A stroke-only Gaussian has no background input. If the outline
        // misses the complete read neighbourhood, all original Gaussian
        // taps are transparent; no paint program or field is needed here.
        if self.cull_empty_gaussian
            && !geometric
            && n.fills.iter().all(|f| !f.visible || f.opacity <= 0.)
            && n.effects
                .iter()
                .any(|e| e.visible && e.kind == "gaussian-blur")
            && requested
                .zip(prepared)
                .is_some_and(|(region, p)| source_filter_constant(n, p, region) == Some(false))
        {
            return Ok(Rect::default());
        }
        let omit_filter = filter_constant == Some(true)
            || self.source_filter_fields
                && requested.is_some_and(|region| {
                    source_occlusion::covers_own_shadow(self.doc, &self.prepared, n, region)
                });
        let has_inactive_gaussian = n
            .effects
            .iter()
            .any(|e| e.visible && crate::fidelity::sketch_gaussian_identity(self.doc, n, e));
        let source_filter_field = if self.gaussian_regions
            && self.source_filter_fields
            && !omit_filter
            && !has_inactive_gaussian
            && self
                .doc
                .color_management
                .as_ref()
                .is_none_or(|c| c.document_space == crate::color::ColorSpace::Srgb)
        {
            match (prepared, requested) {
                (Some(p), Some(region)) => self.filter_planes(n, p, region)?,
                _ => None,
            }
        } else {
            None
        };
        let own_halo = if omit_backdrop || omit_filter {
            0
        } else if let Some(f) = &source_filter_field {
            f.sharp_halo
        } else if self.doc.color_management.is_some()
            && (self.profile != crate::fidelity::RasterProfile::Analytic ||
                // Managed analytic paints use the same integrated rational
                // tent, not the unmanaged three-box Gaussian. Admit only one
                // ordinary blur on an isolated leaf; image/solid coordinates
                // do not use the crop origin as a paint phase. Integer global
                // centres and their complete support stay exactly representable.
                // This changes only a branch-local source allocation: an
                // observable later backdrop still prevents `requested`.
                (!n.mask && !n.clip && !n.passes_backdrop()
                    && n.effects.iter().filter(|e| e.visible).count() == 1
                    && n.effects.iter().filter(|e| e.visible)
                        .all(|e| e.kind == "blur" && e.gradient_blur.is_none())
                    && n.fills.iter().all(|p| !p.visible || matches!(p.kind.as_str(), "solid" | "image"))
                    && requested.is_some_and(|r| {
                        let support = halo(n, matrix).saturating_add(2);
                        [r.x, r.y, r.right(), r.bottom()].iter().all(|v|
                            i64::from(*v).abs() + i64::from(support) <= 1_048_576)
                    })))
            && n.render_children().is_empty()
            && n.strokes.is_empty()
            && n.effects.iter().filter(|e| e.visible).all(|e| {
                e.gradient_blur.is_none()
                    && (e.kind == "blur"
                        || e.kind == "shadow" && e.spread == 0. && e.x == 0. && e.y == 0.)
            })
        {
            n.effects
                .iter()
                .filter(|e| e.visible)
                .map(|e| (e.blur_radius() * scale).ceil() as i32)
                .fold(0_i32, i32::saturating_add)
        } else if self.profile == crate::fidelity::RasterProfile::Analytic {
            crate::geometry_snapshot::effect_read_halo(self.doc, n, matrix)
        } else {
            halo(n, matrix)
        };
        let source_region = requested.map(|r| r.expand(own_halo.saturating_add(2)));
        let wide_image_gaussian = self
            .wide_image_gaussians
            .get(id)
            .copied()
            .filter(|_| !geometric && !has_inactive_gaussian);
        let local_shadow =
            if self.analytic_foreground_tile && analytic_region.is_none() && !omit_filter {
                match (requested, source_region, prepared) {
                    (Some(output), Some(source), Some(p)) => analytic_regions::solid_shadow(
                        self.doc,
                        n,
                        &prepared_owner,
                        output,
                        p.bounds.intersect(source),
                    ),
                    _ => None,
                }
            } else {
                None
            };
        let source_region = local_shadow
            .as_ref()
            .map(|region| region.input)
            .or(source_region);
        let analytic_region = analytic_region.or(local_shadow);
        let uniform_shadow = if self.uniform_shadow_tiles
            && !geometric
            && !omit_filter
            && analytic_region.is_none()
            && staged_region.is_none()
            && wide_image_gaussian.is_none()
        {
            requested
                .zip(source_region)
                .zip(prepared)
                .and_then(|((output, source), p)| {
                    analytic_regions::uniform_inner_shadow(n, p, output, p.bounds.intersect(source))
                })
        } else {
            None
        };
        let extent = wide_image_gaussian
            .as_ref()
            .map(|plan| plan.output)
            .or(analytic_region.as_ref().map(|region| region.input))
            .or(staged_region)
            .or(uniform_shadow)
            .unwrap_or_else(|| source_region.unwrap_or(self.extent));
        // Preparation already includes this leaf's strokes and effect support.
        // Reuse its exact final rejection before rereading paths/control bounds
        // and recomputing the same margins for every offscreen tile candidate.
        if n.render_children().is_empty() {
            if let Some(prepared) = prepared {
                let bounds = prepared.bounds.intersect(extent);
                if bounds.empty() {
                    return Ok(bounds);
                }
            }
        }
        // Prepared bounds already include descendants, strokes and effect
        // support. A normal clipped frame outside this tile cannot contribute
        // pixels or expose descendants. Reject it before walking its subtree;
        // large imported pages otherwise revisit every board for every tile.
        // Keep masks and effect/blend containers on the dependency path.
        if n.kind == "frame"
            && n.clip
            && !n.mask
            && n.blend == "normal"
            && n.effects.iter().all(|effect| !effect.visible)
            && prepared
                .as_ref()
                .is_some_and(|p| p.bounds.intersect(extent).empty())
        {
            return Ok(Rect::default());
        }
        if !geometric
            && requested.is_none()
            && self.stages.is_none()
            && self.analytic_regions.is_none()
            && self.wide_image_gaussians.is_empty()
            && !self.source_filter_fields
            && prepared.is_some_and(|p| p.subtree_cullable && p.bounds.intersect(extent).empty())
        {
            return Ok(Rect::default());
        }
        if self.prune_backdrop_output
            && prepared
                .as_ref()
                .is_some_and(|p| backdrop_output_bounds(n, p).intersect(extent).empty())
        {
            return Ok(Rect::default());
        }
        if !self.paths.contains_key(id) {
            let paths = if n.kind == "text" {
                crate::path::LocalPaths::Text(self.fonts.node_path_shared(n)?)
            } else {
                crate::path::LocalPaths::Owned(n.paths()?)
            };
            self.paths.insert(id.to_owned(), Arc::new(paths));
        }
        let cached = Arc::clone(&self.paths[id]);
        let (fill_path, stroke_path) = cached.pair();
        let needs_own = prepared.is_none()
            || n.clip
            || (self.profile == crate::fidelity::RasterProfile::Analytic
                && n.effects.iter().any(|e| e.visible && e.zoom_blur.is_some()));
        let mut rect = if needs_own {
            fill_path
                .control_bounds(matrix)
                .union(stroke_path.control_bounds(matrix))
        } else {
            Rect::default()
        };
        let own = rect;
        let children = if source_filter_field.as_ref().is_some_and(|f| f.gaussian) {
            &[][..]
        } else {
            n.render_children()
        };
        let start = if self.source_filter_fields && self.stages.is_none() && !geometric {
            source_region.map_or(0, |r| {
                source_occlusion::start(self.doc, &prepared_owner, children, r)
            })
        } else {
            0
        };
        let mask = self.doc.mask_child(n).map(|m| m.id.as_str());
        for (index, child) in children.iter().enumerate() {
            if index < start && mask != Some(child.as_str()) {
                continue;
            }
            let mut b = self.node_with_outline(child, matrix, source_region, geometric)?;
            if n.clip {
                b = b.intersect(own);
                // Apply this parent's backdrop after standalone child-fragment
                // capture. A reused child can then pick up a new board color.
                if let Some(compiled) = self.nodes.get_mut(child.as_str())
                    && compiled.rotated_backdrop_bounds.is_some()
                    && let Some(lens) = self.doc.nodes.get(child)
                {
                    compiled.sketch_backdrop_base =
                        crate::sketch_progressive_blur::clipped_backdrop_base(self.doc, n, lens)
                            .map(|pixel| pixel.0);
                }
            }
            rect = rect.union(b);
        }
        rect = match prepared.as_ref() {
            Some(p) => p.bounds,
            None => {
                let margin = (if self.profile == crate::fidelity::RasterProfile::Analytic {
                    crate::geometry_snapshot::effect_read_halo(self.doc, n, matrix)
                } else {
                    halo(n, matrix)
                }) + (n
                    .strokes
                    .iter()
                    .filter(|s| s.visible)
                    .map(|s| stroke::maximum_width(s) * stroke::allowance_scale(s) * scale)
                    .fold(0., f64::max))
                .ceil() as i32
                    + 2;
                rect.expand(margin)
            }
        }
        .intersect(extent);
        let rect = if self.profile == crate::fidelity::RasterProfile::Analytic {
            crate::zoom_support::isolated_leaf_extent(n, matrix, own, rect)
        } else {
            rect
        };
        if rect.empty() {
            return Ok(rect);
        }
        // The retained tile still owns every sample outside this demand.
        // Keep the original guard, extent and any clip/mask sources. Only
        // omit leaf programs that the scoped compositor would never consume.
        if !geometric
            && !n.mask
            && n.render_children().is_empty()
            && prepared.is_some()
            && self
                .canonical_tile_demand
                .is_some_and(|demand| demand.misses(rect))
        {
            return Ok(rect);
        }
        let full_gaussian = if self.gaussian_regions
            && !omit_filter
            && !has_inactive_gaussian
            && source_filter_field.is_none()
            && analytic_region.is_none()
            && wide_image_gaussian.is_none()
        {
            requested.and_then(|output| gaussian_region_plan(n, matrix, output.intersect(rect)))
        } else {
            None
        };
        let reduced = if source_filter_field.is_none()
            && self.gaussian_reduction > 1
            && self
                .doc
                .color_management
                .as_ref()
                .is_some_and(|c| c.document_space == crate::color::ColorSpace::Srgb)
        {
            let candidate = if self.gaussian_regions && !omit_filter {
                requested.and_then(|output| {
                    gaussian_region_plan_above(n, matrix, output.intersect(rect), 128.)
                })
            } else {
                None
            };
            candidate.as_ref().and_then(|plan| {
                reduced_gaussian_source(n, matrix, plan, fill_path, self.gaussian_reduction)
            })
        } else {
            None
        };
        let fill_contours = match &reduced {
            Some((_, contours)) => Arc::clone(contours),
            None => match prepared.as_ref() {
                Some(p) => Arc::clone(&p.fill),
                None => {
                    let fill = fill_path.flatten(matrix, 0.015625)?;
                    let round = if self.compatible {
                        None
                    } else {
                        crate::sketch_round::fill(self.doc, n, matrix)
                    };
                    Arc::new(round.unwrap_or(fill))
                }
            },
        };
        let fill_rect = reduced.as_ref().map_or(rect, |(plan, _)| plan.source);
        let rule = if n.kind == "text" || !n.fill_even_odd() {
            "nonzero"
        } else {
            "evenodd"
        };
        let fill = self.area_path(
            &fill_contours,
            (id, 0),
            fill_rect,
            rule == "evenodd",
            if reduced.is_some() {
                None
            } else {
                prepared.as_ref().map(|p| p.fill_program_bounds)
            },
            Some(&fill_contours),
        )?;
        let mut strokes = Vec::new();
        let inverse = matrix.inverse_composed(rect)?;
        let rgba8 = self.compatible;
        let sketch_bitmap_sampling = !rgba8
            && self.doc.color_management.is_none()
            && crate::interop::sketch_binding(self.doc, n, "sketchSourceBitmap") == Some("true");
        let fill_empty = fill_path.commands.is_empty();
        let has_open_subpath = !fill_empty
            && stroke_path
                .commands
                .chunk_by(|_, next| !matches!(next, crate::path::Command::Move(_)))
                .any(|contour| {
                    !contour.is_empty()
                        && !matches!(contour.last(), Some(crate::path::Command::Close))
                });
        for (index, s) in n
            .strokes
            .iter()
            .enumerate()
            .filter(|(_, s)| crate::individual_stroke::stroke_has_ink(n, s))
        {
            let pre_aligned = crate::individual_stroke::weights_for(n, s).is_some() || fill_empty;
            let (outline, open_outline) = if let Some(p) = prepared.as_ref() {
                (
                    Arc::clone(&p.strokes[index]),
                    p.open_strokes.get(index).cloned(),
                )
            } else if let Some(mut outline) = crate::individual_stroke::expand_node_stroke(
                n,
                s,
                (0.125 / scale.max(1e-6)).clamp(1e-6, 1.),
                0.,
            )? {
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (Arc::new(outline), None)
            } else if n.clips_separate_stroke_to_fill() && !fill_empty && s.align != "center" {
                let tol = (0.125 / scale.max(1e-6)).max(1e-6);
                let lines = stroke_path.flatten(Transform::default(), tol.min(1.))?;
                let mut outline = stroke::expand_clipped_to_fill(&lines, s, tol, 0.)?;
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (Arc::new(outline), None)
            } else if has_open_subpath && s.align != "center" {
                let tol = (0.125 / scale.max(1e-6)).max(1e-6);
                let lines = stroke_path.flatten(Transform::default(), tol.min(1.))?;
                let (closed_lines, open_lines): (Vec<_>, Vec<_>) =
                    lines.into_iter().partition(|c| c.closed);
                let mut closed_out = if closed_lines.is_empty() {
                    Vec::new()
                } else {
                    stroke::expand(&closed_lines, s, tol, 0.)?
                };
                for c in &mut closed_out {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                let mut open_out = if open_lines.is_empty() {
                    Vec::new()
                } else {
                    stroke::expand(&open_lines, s, tol, 0.)?
                };
                for c in &mut open_out {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (
                    Arc::new(closed_out),
                    (!open_out.is_empty()).then(|| Arc::new(open_out)),
                )
            } else {
                let lines = stroke_path.flatten(
                    Transform::default(),
                    (0.125 / scale.max(1e-6)).clamp(1e-6, 1.),
                )?;
                let mut outline =
                    stroke::expand(&lines, s, (0.125 / scale.max(1e-6)).max(1e-6), 0.)?;
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (Arc::new(outline), None)
            };
            if !outline.is_empty() || open_outline.as_ref().is_none_or(|o| o.is_empty()) {
                let path = self.area_path(
                    &outline,
                    (id, index + 1),
                    rect,
                    false,
                    prepared.as_ref().map(|p| p.stroke_program_bounds[index]),
                    Some(&outline),
                )?;
                strokes.push(GpuStroke {
                    path,
                    paint: GpuPaint::new(
                        self.doc,
                        &s.paint,
                        inverse,
                        [n.width, n.height],
                        rect,
                        rgba8 && self.profile.is_export(),
                        self.doc.color_management,
                    )?
                    .with_sketch_bitmap_sampling(sketch_bitmap_sampling),
                    align: if pre_aligned {
                        "center".into()
                    } else {
                        s.align.clone()
                    },
                });
            }
            if let Some(open) = open_outline.filter(|o| !o.is_empty()) {
                let path = self.area_path(
                    &open,
                    (id, n.strokes.len() + index + 1),
                    rect,
                    false,
                    prepared.as_ref().map(|p| p.stroke_program_bounds[index]),
                    Some(&open),
                )?;
                strokes.push(GpuStroke {
                    path,
                    paint: GpuPaint::new(
                        self.doc,
                        &s.paint,
                        inverse,
                        [n.width, n.height],
                        rect,
                        rgba8 && self.profile.is_export(),
                        self.doc.color_management,
                    )?
                    .with_sketch_bitmap_sampling(sketch_bitmap_sampling),
                    align: "center".into(),
                });
            }
        }
        let packet_children = if source_filter_field
            .as_ref()
            .is_some_and(|f| f.gaussian && !f.group_roots.is_empty())
        {
            vec![]
        } else {
            n.render_children().to_vec()
        };
        let tints = n
            .tint_paints()
            .map(|paint| {
                GpuPaint::new(
                    self.doc,
                    paint,
                    inverse,
                    [n.width, n.height],
                    rect,
                    rgba8 && self.profile.is_export(),
                    self.doc.color_management,
                )
            })
            .collect::<Result<Vec<_>, _>>()?;
        let opaque_coverage = opaque_interior(n, matrix, extent);
        self.compiled_order.push(id.to_owned());
        let sketch_gradient = self.profile == crate::fidelity::RasterProfile::Analytic
            && !geometric
            && n.background_fills()
                .next()
                .is_some_and(|paint| paint.kind == "linear")
            && prepared
                .and_then(|p| crate::coverage::rectangle(&p.fill))
                .is_some_and(|edges| {
                    crate::sketch_gradient::SketchGradient::for_node(self.doc, n, matrix, edges)
                        .is_some()
                });
        #[cfg(not(target_arch = "wasm32"))]
        let mut device_layer_blurs = Vec::new();
        self.nodes.insert(
            id.to_owned(),
            GpuNode {
                #[cfg(not(target_arch = "wasm32"))]
                export_backdrop_right: if rgba8
                    && self.profile.is_export()
                    && n.kind == "rectangle"
                    && n.backdrop_effect().is_some()
                {
                    prepared
                        .and_then(|p| crate::coverage::rectangle(&p.fill))
                        .map(|edges| edges[2])
                } else {
                    None
                },
                analytic_region: analytic_region.clone(),
                uniform_inner_shadow: uniform_shadow.is_some().then_some(true),
                wide_image_gaussian,
                optical_prefix_next: None,
                source_filter_field,
                gaussian_region: reduced.map(|(plan, _)| plan).or(full_gaussian),
                opaque_coverage,
                shadow_paint_alpha: n
                    .effects
                    .iter()
                    .any(|effect| effect.visible && n.knock_out_outer_shadow(effect))
                    .then(|| n.effective_shadow_paint_alpha(self.doc.color_management))
                    .filter(|alpha| *alpha < 1.),
                passthrough: n.passes_backdrop(),
                backdrop_box: crate::coverage::backdrop_box(
                    crate::bounds::path_bounds(fill_path, matrix),
                    self.stages
                        .as_ref()
                        .and_then(|s| s.backdrop_inputs.get(id))
                        .copied()
                        .unwrap_or(extent),
                ),
                sketch_backdrop_base: None,
                rotated_backdrop_bounds: n.backdrop_effect().and_then(|fx| {
                    crate::sketch_progressive_blur::RotatedBackdrop::for_node(
                        self.doc, n, fx, matrix,
                    )
                    .map(crate::sketch_progressive_blur::RotatedBackdrop::limits)
                }),
                backdrop_output_box: self
                    .backdrop_outputs
                    .get(id)
                    .map(|r| r.intersect(rect))
                    .filter(|r| !r.empty())
                    .map(|r| {
                        [
                            f64::from(r.x),
                            f64::from(r.y),
                            f64::from(r.w),
                            f64::from(r.h),
                        ]
                    }),
                shadow_output_box: self
                    .shadow_outputs
                    .get(id)
                    .map(|r| r.intersect(rect))
                    .filter(|r| !r.empty())
                    .map(|r| {
                        [
                            f64::from(r.x),
                            f64::from(r.y),
                            f64::from(r.w),
                            f64::from(r.h),
                        ]
                    }),
                children_input_box: self
                    .stages
                    .as_ref()
                    .and_then(|s| s.children_inputs.get(id))
                    .copied()
                    .map(device_box),
                post_composite_box: self
                    .stages
                    .as_ref()
                    .and_then(|s| s.post_composites.get(id))
                    .copied()
                    .map(device_box),
                suffix_box: None,
                id: id.into(),
                rect,
                matrix,
                inverse,
                size: [n.width, n.height],
                direct_partial_gradient: rgba8
                    && crate::figma_gradient::direct_partial_leaf(n, matrix, self.profile),
                sharp_linear_layer: crate::sketch_progressive_blur::sharp_linear_layer(n),
                sketch_zoom_sampling: n.effects.iter().any(|e| e.visible && e.zoom_blur.is_some())
                    && crate::zoom_blur::sketch_sampling(self.doc, n),
                sketch_motion_output: (self.profile == crate::fidelity::RasterProfile::Analytic)
                    .then(|| crate::spatial_blur::sketch_output(self.doc, n, matrix))
                    .flatten(),
                sketch_layer_gaussian: (!rgba8)
                    .then(|| {
                        n.effects
                            .iter()
                            .find(|effect| effect.visible)
                            .and_then(|effect| {
                                crate::sketch_layer_gaussian::SketchLayerGaussian::for_effect(
                                    self.doc, n, effect, matrix,
                                )
                            })
                    })
                    .flatten(),
                sketch_motion_phase_axis: sketch_bitmap_sampling
                    .then(|| crate::paint::sketch_motion_phase_axis(self.doc, n))
                    .flatten(),
                glass_shape: n
                    .effects
                    .iter()
                    .any(|e| e.glass.is_some() || (e.visible && e.evaluated_glass().is_some()))
                    .then(|| crate::optics::GlassShape::from_node(n))
                    .flatten(),
                capture_replay: if rgba8 && self.profile.is_export() {
                    n.backdrop_effect()
                        .map(|fx| crate::glass_capture::recipe(self.doc, n, matrix, fx))
                        .transpose()?
                        .flatten()
                } else {
                    None
                },
                texture_replay: if rgba8 && self.profile.is_export() {
                    n.effects
                        .iter()
                        .find(|fx| fx.visible && fx.kind == "texture")
                        .map(|fx| crate::texture_replay::recipe(self.doc, n, matrix, fx))
                        .transpose()?
                        .flatten()
                } else {
                    None
                },
                tint: tints.first().cloned(),
                tints,
                fill,
                fills: n
                    .background_fills()
                    .filter(|p| p.visible)
                    .map(|p| {
                        GpuPaint::new(
                            self.doc,
                            p,
                            inverse,
                            [n.width, n.height],
                            rect,
                            rgba8 && self.profile.is_export(),
                            self.doc.color_management,
                        )
                        .map(|paint| {
                            let mut paint =
                                paint.with_sketch_bitmap_sampling(sketch_bitmap_sampling);
                            paint.sketch_cover_fill_footprint = self.profile
                                == crate::fidelity::RasterProfile::Analytic
                                && crate::paint::sketch_cover_fill_footprint(self.doc, n, p);
                            paint.sketch_gradient = sketch_gradient;
                            if sketch_gradient {
                                paint.fixed_gradient = None;
                            }
                            if matches!(p.kind.as_str(), "linear" | "image" | "mesh")
                                && let Some(projection) = n.copied_paint_projection()
                            {
                                // The projected contour stays the coverage path.
                                // Affine gradient planes would recolor that contour
                                // in node-local space, so the homography replaces them.
                                paint.paint_projection = Some(projection);
                                paint.gradient_plane = None;
                                paint.fixed_gradient = None;
                                paint.figma_gradient = false;
                                paint.sketch_gradient = false;
                            }
                            paint
                        })
                    })
                    .collect::<Result<_, String>>()?,
                strokes,
                children: packet_children,
                mask_type: n.mask_type.clone(),
                mask_id: self.doc.mask_child(n).map(|m| m.id.clone()),
                mask: n.mask,
                clip: n.clip,
                opacity: n.opacity,
                blend: if sketch_gradient {
                    crate::sketch_gradient::BLEND
                } else {
                    n.composite_blend()
                }
                .to_owned(),
                effects: n
                    .effects
                    .iter()
                    .filter(|e| {
                        e.visible
                            && !crate::fidelity::sketch_gaussian_identity(self.doc, n, e)
                            && if let Some(region) = &analytic_region {
                                !(region.omit_shadow
                                    && e.kind == "shadow"
                                    && e.effective_blend() == "normal")
                            } else {
                                !(opaque_coverage
                                    && e.kind == "shadow"
                                    && e.effective_blend() == "normal")
                                    && !(omit_backdrop && e.kind == "background-blur")
                                    && !omit_filter
                            }
                    })
                    .cloned()
                    .enumerate()
                    .map(|(_effect_index, mut e)| {
                        if e.kind == "shadow"
                            && !rgba8
                            && self.doc.color_management.is_none()
                            && scale > 0.
                        {
                            let radius = n.text_shadow_radius(&e, scale);
                            if radius != e.radius * scale {
                                e.radius = radius / scale;
                            }
                        }
                        // The compiled shadow carries the painter operation;
                        // the authored effect keeps its Sketch roundtrip data.
                        e.shadow_knockout = n.knock_out_outer_shadow(&e);
                        // Normalize only the layer-blur activation here, before
                        // native/WebGPU/WebGL2 consume the shared scene contract.
                        if e.kind == "blur" {
                            let device_radius = e.blur_radius() * scale;
                            #[cfg(not(target_arch = "wasm32"))]
                            if e.gradient_blur.is_none()
                                && let Some(plan) = crate::effects::DeviceLayerBlur::for_node(
                                    n,
                                    self.profile,
                                    rgba8 && self.doc.color_management.is_none(),
                                )
                            {
                                device_layer_blurs.push((_effect_index, plan, device_radius));
                            }
                            if !crate::fidelity::layer_blur_active(
                                device_radius,
                                self.profile,
                                self.doc.color_management.is_some(),
                                self.interactive_effects,
                            ) {
                                e.radius = 0.;
                            } else if n.kind == "rectangle"
                                && e.gradient_blur.is_none()
                                && self.doc.color_management.is_none()
                                && self.profile == crate::fidelity::RasterProfile::Figma
                                && scale > 0.
                            {
                                let adjusted =
                                    crate::effects::figma_export_tent_radius(device_radius);
                                if adjusted != device_radius {
                                    // The shader multiplies this radius by the same
                                    // matrix scale, so CPU and GPU share the bias.
                                    e.radius = adjusted / scale;
                                }
                            }
                        }
                        e
                    })
                    .collect(),
                #[cfg(not(target_arch = "wasm32"))]
                device_layer_blurs,
            },
        );
        for (fx_idx, fx) in n.effects.iter().enumerate().filter(|(_, e)| e.visible) {
            let key = crate::sketch_shadow_optics::spread_path_key(id, fx);
            if !self.shadow_spread_paths.contains_key(&key)
                && let Some(contours) =
                    crate::sketch_shadow_optics::spread_shape_contours(self.doc, n, fx, matrix)?
            {
                let mut spread_path =
                    self.area_path(&contours, (id, 4096 + fx_idx), rect, false, None, None)?;
                if self.profile != crate::fidelity::RasterProfile::Analytic {
                    spread_path.analytic_rect = None;
                    spread_path.sample_count = Some(4);
                }
                self.shadow_spread_paths.insert(key, spread_path);
            }
        }
        Ok(rect)
    }
}
impl Engine {
    /// Shared JSON request envelope; geometry travels separately in the browser
    /// packet so decimal formatting never sits on the interactive hot path.
    pub fn compile_gpu_request(&mut self, request: &str) -> Result<GpuScene, String> {
        self.compile_gpu_request_value(serde_json::from_str(request).map_err(|e| e.to_string())?)
    }
    pub(crate) fn compile_gpu_request_value(
        &mut self,
        mut value: serde_json::Value,
    ) -> Result<GpuScene, String> {
        let object = value
            .as_object_mut()
            .ok_or("Render options must be an object")?;
        if let Some(split) = object.remove("gpuNestedSplit") {
            if object.contains_key("gpuSiblingInterval")
                || object.contains_key("gpuRoots")
                || object.contains_key("gpuPoseLeaf")
                || object
                    .get("gpuNeutralPageGroup")
                    .is_some_and(|v| v == &serde_json::Value::Bool(true))
            {
                return Err("Invalid nested split".into());
            }
            let (target, part, exclude_above) = Engine::parse_nested_split_json(&split)?;
            let page = object
                .get("pageId")
                .and_then(|v| v.as_str())
                .ok_or("Missing render page")?;
            let mut scoped = self.snapshot_nested_split(page, &target, part, &exclude_above)?;
            return scoped.compile_gpu_request_value(value);
        }
        if let Some(interval) = object.remove("gpuSiblingInterval") {
            let interval = interval.as_object().ok_or("Invalid sibling interval")?;
            if interval.len() != 5
                || object.contains_key("gpuRoots")
                || object.contains_key("gpuPoseLeaf")
                || object
                    .get("gpuNeutralPageGroup")
                    .is_some_and(|v| v == &serde_json::Value::Bool(true))
            {
                return Err("Invalid sibling interval".into());
            }
            let parent = interval
                .get("parent")
                .and_then(|v| v.as_str())
                .ok_or("Invalid sibling interval")?
                .to_owned();
            let start = usize::try_from(
                interval
                    .get("start")
                    .and_then(|v| v.as_u64())
                    .ok_or("Invalid sibling interval")?,
            )
            .map_err(|_| "Invalid sibling interval")?;
            let end = usize::try_from(
                interval
                    .get("end")
                    .and_then(|v| v.as_u64())
                    .ok_or("Invalid sibling interval")?,
            )
            .map_err(|_| "Invalid sibling interval")?;
            let paint_parent = interval
                .get("paintParent")
                .and_then(|v| v.as_bool())
                .ok_or("Invalid sibling interval")?;
            let clip_children = interval
                .get("clipChildren")
                .and_then(|v| v.as_bool())
                .ok_or("Invalid sibling interval")?;
            let page = object
                .get("pageId")
                .and_then(|v| v.as_str())
                .ok_or("Missing render page")?;
            let mut scoped = self.snapshot_sibling_interval(
                page,
                &parent,
                start,
                end,
                paint_parent,
                clip_children,
            )?;
            return scoped.compile_gpu_request_value(value);
        }
        let neutral_page_group = match object.remove("gpuNeutralPageGroup") {
            None => false,
            Some(serde_json::Value::Bool(v)) => v,
            _ => return Err("Invalid neutral page group policy".into()),
        };
        if neutral_page_group
            && (!object.contains_key("gpuRoots")
                || object.get("rasterProfile").and_then(|v| v.as_str()) != Some("figmaSubpixel")
                || object.get("pixelPreview").is_some_and(|v| !v.is_null())
                || object.get("animation").is_some_and(|v| !v.is_null()))
        {
            return Err("Neutral group scope requires a static display root request".into());
        }
        if let Some(roots) = object.remove("gpuRoots") {
            let roots: Vec<String> =
                serde_json::from_value(roots).map_err(|_| "Invalid render roots")?;
            let page = object
                .get("pageId")
                .and_then(|v| v.as_str())
                .ok_or("Missing render page")?;
            let mut scoped = self.snapshot_render_roots(page, &roots, neutral_page_group)?;
            return scoped.compile_gpu_request_value(value);
        }
        // Allocation changes remain opt-in until the independent GPU/whole-app
        // gates pass. This is a trusted request policy, never document state.
        let gaussian_regions = match object.remove("gpuGaussianRegions") {
            None => false,
            Some(serde_json::Value::Bool(v)) => v,
            _ => return Err("Invalid Gaussian region policy".into()),
        };
        let gaussian_reduction = match object.remove("gpuGaussianReduction") {
            None => 0,
            Some(serde_json::Value::Number(v)) => match v.as_u64() {
                Some(0) => 0,
                Some(v @ (2 | 4 | 8)) if gaussian_regions => v as u32,
                _ => return Err("Invalid Gaussian reduction policy".into()),
            },
            _ => return Err("Invalid Gaussian reduction policy".into()),
        };
        let source_filter_fields = match object.remove("gpuSourceFilterFields") {
            None | Some(serde_json::Value::Bool(false)) => false,
            Some(serde_json::Value::Bool(true)) if gaussian_regions => true,
            _ => return Err("Invalid source shadow field policy".into()),
        };
        let page_background = match object.remove("gpuPageBackground") {
            None => false,
            Some(serde_json::Value::Bool(v)) => v,
            _ => return Err("Invalid page background policy".into()),
        };
        let analytic_regions = match object.remove("gpuAnalyticRegions") {
            None => false,
            Some(serde_json::Value::Bool(value)) => value,
            _ => return Err("Invalid analytic region policy".into()),
        };
        let painter_support = match object.remove("gpuPainterSupport") {
            None => false,
            Some(serde_json::Value::Bool(value)) => value,
            Some(_) => return Err("Invalid GPU painter support policy".into()),
        };
        let retain_tile_fragments = match object.remove("gpuRetainTileFragments") {
            None => false,
            Some(serde_json::Value::Bool(value)) => value,
            _ => return Err("Invalid tile fragment retention policy".into()),
        };
        let capture_reads = match object.remove("gpuPainterCaptureReads") {
            None => false,
            Some(serde_json::Value::Bool(value)) => value,
            Some(_) => return Err("Invalid GPU painter capture-read policy".into()),
        };
        if capture_reads && !painter_support {
            return Err("GPU painter capture reads require painter support".into());
        }
        let region = object
            .remove("gpuViewport")
            .map(serde_json::from_value::<Rect>)
            .transpose()
            .map_err(|e| format!("Invalid GPU viewport: {e}"))?;
        let capture = object
            .remove("captureViewport")
            .map(serde_json::from_value::<Rect>)
            .transpose()
            .map_err(|e| format!("Invalid native capture: {e}"))?;
        if capture.is_some() && region.is_some() {
            return Err("Ambiguous GPU region".into());
        }
        let cull_empty_gaussian = match object.remove("gpuCullEmptyGaussian") {
            None | Some(serde_json::Value::Bool(false)) => false,
            Some(serde_json::Value::Bool(true)) => true,
            _ => return Err("Invalid Gaussian culling policy".into()),
        };
        let tile_parts = object
            .remove("gpuCanonicalTileParts")
            .map(serde_json::from_value::<[Rect; 2]>)
            .transpose()
            .map_err(|_| "Invalid canonical tile parts")?;
        let tile_demand = object
            .remove("gpuCanonicalTileDemand")
            .map(serde_json::from_value::<Rect>)
            .transpose()
            .map_err(|_| "Invalid canonical tile demand")?;
        if tile_parts.is_some() && tile_demand.is_none() {
            return Err("CANONICAL_TILE_DEMAND_UNAVAILABLE".into());
        }
        let tile_demand = tile_demand.map(|bounds| CanonicalTileDemand {
            bounds,
            parts: tile_parts,
        });
        let pose_leaf = object
            .remove("gpuPoseLeaf")
            .map(|v| match v {
                serde_json::Value::String(id) if !id.is_empty() && id.len() <= 256 => Ok(id),
                _ => Err("Invalid GPU pose leaf".to_owned()),
            })
            .transpose()?;
        let prepare = object
            .remove("prepareViewport")
            .map(serde_json::from_value::<Rect>)
            .transpose()
            .map_err(|e| format!("Invalid prepare viewport: {e}"))?;
        if prepare.is_some_and(|r| {
            r.empty()
                || r.w > 32_000_000
                || r.h > 32_000_000
                || i64::from(r.x).abs() > 16_000_000
                || i64::from(r.y).abs() > 16_000_000
        }) {
            return Err("Invalid prepare viewport bounds".into());
        }
        let options = self.parse_options(value)?;
        let cull_empty_gaussian = cull_empty_gaussian
            && capture.is_some()
            && crate::preparation::native_packet_scope()
            && options.raster_profile == crate::fidelity::RasterProfile::Analytic
            && analytic_regions
            && !painter_support
            && !gaussian_regions
            && options.animation.is_none()
            && options.pixel_preview.is_none()
            && !options.interactive_effects;
        if pose_leaf.is_some()
            && (!crate::preparation::native_packet_scope()
                || (capture.is_none() && region.is_some())
                || options.raster_profile != crate::fidelity::RasterProfile::Analytic
                || options.animation.is_some()
                || options.pixel_preview.is_some()
                || options.interactive_effects
                || painter_support
                || gaussian_regions
                || source_filter_fields
                || tile_demand.is_some()
                || self.source_compile_context.is_some())
        {
            return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
        }
        if let Some(demand) = tile_demand {
            let bounds = demand.bounds;
            let admitted = region.is_some_and(|tile| {
                !bounds.empty()
                    && [bounds.x, bounds.y, bounds.right(), bounds.bottom()]
                        .iter()
                        .all(|v| i64::from(*v).abs() <= 1_048_576)
                    && bounds.intersect(tile.expand(2)) == bounds
                    && bounds.pixels() * 2 <= tile.pixels()
                    && demand.parts.is_none_or(|parts| {
                        parts
                            .iter()
                            .all(|part| !part.empty() && part.intersect(bounds) == *part)
                    })
            });
            if !crate::preparation::native_packet_scope()
                || !admitted
                || capture.is_some()
                || options.raster_profile != crate::fidelity::RasterProfile::Analytic
                || options.animation.is_some()
                || options.grid
                || options.checkerboard
                || options.pixel_preview.is_some()
                || options.interactive_effects
                || painter_support
                || gaussian_regions
                || source_filter_fields
                || analytic_regions
                || self.source_compile_context.is_some()
            {
                return Err("CANONICAL_TILE_DEMAND_UNAVAILABLE".into());
            }
        }
        // This stricter allocation candidate has no authority over exports,
        // pixel preview or the ordinary whole-document compile API.
        let capture_reads =
            capture_reads && !options.raster_profile.is_export() && options.pixel_preview.is_none();
        let mut scene = if let Some(capture) = capture {
            if options.pixel_preview.is_some() || options.raster_profile.is_export() {
                return Err("Native capture is a canvas operation".into());
            }
            self.compile_gpu_region_impl(
                &options,
                capture,
                prepare.or(Some(capture)),
                true,
                painter_support,
                capture_reads,
                gaussian_regions,
                gaussian_reduction,
                source_filter_fields,
                analytic_regions,
                false,
                None,
                cull_empty_gaussian,
                pose_leaf.as_deref(),
            )?
        } else {
            match region {
                Some(region) => self.compile_gpu_region_impl(
                    &options,
                    region,
                    prepare.or(Some(region)),
                    false,
                    painter_support,
                    capture_reads,
                    gaussian_regions,
                    gaussian_reduction,
                    source_filter_fields,
                    analytic_regions,
                    retain_tile_fragments,
                    tile_demand,
                    false,
                    None,
                ),
                None => {
                    if pose_leaf.is_some() {
                        self.prepare_frame(&options)?;
                        self.compile_gpu_scene(
                            &options,
                            None,
                            None,
                            false,
                            false,
                            false,
                            0,
                            false,
                            false,
                            false,
                            None,
                            false,
                            pose_leaf.as_deref(),
                        )
                    } else {
                        self.compile_gpu(&options)
                    }
                }
            }?
        };
        if tile_demand.is_none()
            && page_background
            && !scene.transparent
            && !scene.grid
            && !scene.checkerboard
            && !scene.software_raster
            && scene.resolve.is_none()
            && scene.presentation.is_none()
            && options.animation.is_none()
        {
            // A resolved viewport projection cannot certify what is absent
            // from the full page. Its private context carries the complete
            // owner's support at this exact camera and revision.
            scene.page_paint_rects = if let Some(context) = &self.source_compile_context {
                context.page_paint_rects.clone()
            } else {
                self.complete_page_paint_rects(
                    &options,
                    scene
                        .output
                        .unwrap_or_else(|| Rect::new(0, 0, scene.width, scene.height)),
                )?
            };
        }
        Ok(scene)
    }

    pub(crate) fn complete_page_paint_rects(
        &mut self,
        options: &RenderOptions,
        output: Rect,
    ) -> Result<Option<Vec<[f64; 4]>>, String> {
        let camera = Transform([options.view.zoom, 0., 0., options.view.zoom, 0., 0.]);
        let Some(doc) = self.doc.as_ref() else {
            return Ok(None);
        };
        if !crate::dirty_region::page_background_can_sample(
            doc,
            &options.page_id,
            camera,
            [options.view.x, options.view.y],
            output,
        ) {
            return Ok(None);
        }
        let quantized = self.fonts.glyph_origin_quantization();
        let cache = self.page_support.get_or_insert_with(Default::default);
        let bounds = cache
            .resolve(
                doc,
                &options.page_id,
                &self.fonts,
                options.view.zoom,
                quantized,
                self.geo_revision,
                Some(&self.paths),
            )
            .map(|rects| {
                rects
                    .iter()
                    .map(|b| {
                        [
                            b[0] + options.view.x,
                            b[1] + options.view.y,
                            b[2] + options.view.x,
                            b[3] + options.view.y,
                        ]
                    })
                    .collect()
            });
        crate::render_cancellation::checkpoint()?;
        Ok(bounds)
    }

    pub fn compile_gpu(&mut self, options: &RenderOptions) -> Result<GpuScene, String> {
        self.prepare_frame(options)?;
        if options.pixel_preview.is_some() {
            let plan = crate::preview::plan(options)?;
            let mut scene = self.compile_gpu(&plan.source)?;
            scene.presentation = Some(plan.presentation);
            return Ok(scene);
        }
        if options.raster_profile.is_export() {
            let source = self.export_source(options, options.width, options.height)?;
            let mut scene = self.compile_gpu_scene(
                &source, None, None, false, false, false, 0, false, false, false, None, false, None,
            )?;
            scene.resolve = Some(crate::preview::Presentation {
                width: options.width,
                height: options.height,
                offset_x: 0.,
                offset_y: 0.,
                scale: 0.5,
                software_color_coverage: source.raster_profile.is_software()
                    && self.allows_software_color_coverage(options),
            });
            for n in scene.nodes.values_mut() {
                n.fill.analytic_rect = None;
                n.fill.sample_count = Some(4);
                for path in n.strokes.iter_mut().map(|s| &mut s.path).chain(
                    n.source_filter_field
                        .iter_mut()
                        .flat_map(|f| f.channels_mut().map(|m| &mut m.path)),
                ) {
                    path.analytic_rect = None;
                    path.sample_count = Some(4);
                }
            }
            return Ok(scene);
        }
        self.compile_gpu_scene(
            options, None, None, false, false, false, 0, false, false, false, None, false, None,
        )
    }
    /// Compile a bounded crop in the original camera's device coordinate system.
    /// Only integer allocation/coverage limits change; authored transforms,
    /// inverse matrices, parameter fields and their operation order are retained.
    /// `prepare` optionally widens the geometry-prepare guard to a superset
    /// (the union of a request's crops) so the flattened-geometry phase can be
    /// cached per camera and shared by every tile in that request.
    pub fn compile_gpu_region(
        &mut self,
        options: &RenderOptions,
        region: Rect,
        prepare: Option<Rect>,
    ) -> Result<GpuScene, String> {
        self.compile_gpu_region_impl(
            options, region, prepare, false, false, false, false, 0, false, false, false, None,
            false, None,
        )
    }
    fn compile_gpu_region_impl(
        &mut self,
        options: &RenderOptions,
        region: Rect,
        prepare: Option<Rect>,
        capture: bool,
        painter_support: bool,
        capture_reads: bool,
        gaussian_regions: bool,
        gaussian_reduction: u32,
        source_filter_fields: bool,
        analytic_regions: bool,
        retain_tile_fragments: bool,
        tile_demand: Option<CanonicalTileDemand>,
        cull_empty_gaussian: bool,
        pose_leaf: Option<&str>,
    ) -> Result<GpuScene, String> {
        // The production gutter tile is TILE_SIZE + 2 pixels wide.
        if region.empty()
            || region.w
                > if capture {
                    8192
                } else {
                    crate::tile_stack::TILE_SIZE as u32 + 2
                }
            || region.h
                > if capture {
                    8192
                } else {
                    crate::tile_stack::TILE_SIZE as u32 + 2
                }
            || capture && region.pixels() > 8_388_608
            || i64::from(region.x).abs() > 16_000_000
            || i64::from(region.y).abs() > 16_000_000
        {
            return Err("Invalid GPU tile viewport".into());
        }
        if options.pixel_preview.is_some() {
            return Err("Pixel preview uses complete-frame presentation".into());
        }
        self.prepare_frame(options)?;
        let mut cropped = options.clone();
        cropped.width = region.w;
        cropped.height = region.h;
        let mut scene = if options.raster_profile.is_export() {
            let source = self.export_source(&cropped, region.w, region.h)?;
            let source_region = Rect::new(region.x * 2, region.y * 2, region.w * 2, region.h * 2);
            let source_prepare = prepare.map(|r| Rect::new(r.x * 2, r.y * 2, r.w * 2, r.h * 2));
            let mut scene = self.compile_gpu_scene(
                &source,
                Some(source_region),
                source_prepare,
                painter_support,
                capture_reads,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                None,
            )?;
            scene.resolve = Some(crate::preview::Presentation {
                width: region.w,
                height: region.h,
                offset_x: 0.,
                offset_y: 0.,
                scale: 0.5,
                software_color_coverage: source.raster_profile.is_software()
                    && self.allows_software_color_coverage(options),
            });
            scene
        } else {
            self.compile_gpu_scene(
                &cropped,
                Some(region),
                prepare,
                painter_support,
                capture_reads,
                gaussian_regions,
                gaussian_reduction,
                source_filter_fields,
                analytic_regions,
                retain_tile_fragments,
                tile_demand,
                cull_empty_gaussian,
                pose_leaf,
            )?
        };
        scene.output = Some(region);
        // Version 8 adds a global output rectangle. Older consumers must reject
        // it rather than silently present a crop at origin zero.
        scene.version = 8;
        Ok(scene)
    }
    pub fn gpu_compile_cache_stats(&self) -> serde_json::Value {
        let mut stats=self.camera_prepare.as_ref().map(|cache|serde_json::json!({"hits":cache.programs.hits,
            "builds":cache.programs.builds,"programShifts":cache.programs.shifts,"bytes":cache.programs.bytes+cache.fragments.bytes,"fragmentHits":cache.fragments.hits,"fragmentBuilds":cache.fragments.builds,"entries":cache.programs.len(),
            "preparedNodes":cache.prepared.len(),"pathNodes":self.paths.len(),"prepareReuses":cache.reuses,"retainedNodes":cache.retained_nodes,
            "prepareRootVisits":cache.root_prepares,"textPaths":self.fonts.text_path_cache_stats(),"residentStrokes":self.local_strokes.stats(),"cameraResidency":self.camera_residency.stats()}))
            .unwrap_or_else(||serde_json::json!({"hits":0,"builds":0,"bytes":0,"entries":0}));
        stats["frameScene"] = self.frame_scene.stats();
        stats["worldSupportBytes"] =
            serde_json::json!(self.world_support.as_ref().map_or(0, |c| c.index.bytes()));
        stats["marginIndexBytes"] = serde_json::json!(
            self.world_support
                .as_ref()
                .and_then(|c| c.margin.as_ref())
                .map_or(0, |m| m.bytes())
        );
        stats["marginIndexNodes"] = serde_json::json!(
            self.world_support
                .as_ref()
                .and_then(|c| c.margin.as_ref())
                .map_or(0, |m| m.nodes())
        );
        stats
    }
    pub(crate) fn reserve_render_cache_bytes(&mut self) {
        let frame = self.frame_scene.bytes().saturating_add(
            self.source_compile_context
                .as_ref()
                .map_or(0, |c| c.reserved_bytes),
        );
        let support = self.world_support.as_ref().map_or(0, |c| c.bytes());
        if frame.saturating_add(support) > 64 * 1024 * 1024 {
            if let Some(cache) = self.world_support.as_mut() {
                // Keep only the bounded identity/predicate header. Evicted or
                // declined variable-size indices must not rebuild every tile.
                cache.index = std::sync::Arc::new(crate::world_support::WorldSupport::disabled());
                cache.margin = None;
            }
        }
        self.camera_residency.reserve_frame_resources(
            frame.saturating_add(self.world_support.as_ref().map_or(0, |c| c.bytes())),
        );
    }
    fn compile_gpu_scene(
        &mut self,
        options: &RenderOptions,
        viewport: Option<Rect>,
        prepare_viewport: Option<Rect>,
        painter_support: bool,
        capture_reads: bool,
        gaussian_regions: bool,
        gaussian_reduction: u32,
        source_filter_fields: bool,
        analytic_regions: bool,
        retain_tile_fragments: bool,
        tile_demand: Option<CanonicalTileDemand>,
        cull_empty_gaussian: bool,
        pose_leaf: Option<&str>,
    ) -> Result<GpuScene, String> {
        let mut gaussian_regions = gaussian_regions
            && matches!(
                options.raster_profile,
                crate::fidelity::RasterProfile::FigmaSubpixel
                    | crate::fidelity::RasterProfile::Analytic
            )
            && options.pixel_preview.is_none()
            && options.animation.is_none();
        let source_filter_fields = source_filter_fields
            && gaussian_regions
            && self.doc.as_ref().is_some_and(|d| {
                d.color_management
                    .as_ref()
                    .is_none_or(|c| c.document_space == crate::color::ColorSpace::Srgb)
            });
        crate::render_cancellation::checkpoint()?;
        self.resolve_layout()?;
        if self.source_compile_context.as_ref().is_some_and(|c| {
            c.page != options.page_id
                || c.camera != (options.view.x, options.view.y, options.view.zoom)
                || options.animation.is_some()
        }) {
            return Err("Stale source compile context".into());
        }
        let world_revision = if options.animation.is_none() {
            self.static_scene_revision()
        } else {
            None
        };
        if options.width == 0
            || options.height == 0
            || options.width > 8192
            || options.height > 8192
            || options.width as u64 * options.height as u64 > 8_388_608
            || !(0.001..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&options.view.zoom)
            || ![options.view.x, options.view.y]
                .iter()
                .all(|v| v.is_finite())
        {
            return Err("Invalid GPU viewport".into());
        }
        let shared_doc = self.doc.as_ref().ok_or("Load document first")?;
        let doc: &Document = shared_doc;
        let (page_index, page) = doc
            .pages
            .iter()
            .enumerate()
            .find(|(_, p)| p.id == options.page_id)
            .ok_or("Missing page")?;
        let camera = Transform([
            options.view.zoom,
            0.,
            0.,
            options.view.zoom,
            options.view.x,
            options.view.y,
        ]);
        if let Some((revision, quantized, _)) = world_revision {
            if !self.world_support.as_ref().is_some_and(|c| {
                c.revision == revision && c.page == options.page_id && c.quantized == quantized
            }) {
                // Reserve before allocating: inactive cameras, the prior world
                // index and FrameScene share the original 64 MiB allowance.
                // Prefer keeping warm sibling-page cameras when the remaining
                // headroom fits this page's world support; only evict when needed.
                self.world_support = None;
                let base_used = self.frame_scene.bytes().saturating_add(
                    self.source_compile_context
                        .as_ref()
                        .map_or(0, |c| c.reserved_bytes),
                );
                let total_allowance = (64 * 1024 * 1024_usize).saturating_sub(base_used);
                let mut allowance = total_allowance.saturating_sub(self.camera_residency.bytes);
                if allowance < 8 * 1024 * 1024 && self.camera_residency.bytes > 0 {
                    let keep = total_allowance.saturating_sub(16 * 1024 * 1024);
                    self.camera_residency
                        .reserve_frame_resources((64 * 1024 * 1024_usize).saturating_sub(keep));
                    allowance = total_allowance.saturating_sub(self.camera_residency.bytes);
                }
                let mut margin = if self.source_compile_context.is_some() {
                    None
                } else {
                    crate::margin_index::MarginIndex::build(doc, &page.children, allowance)?
                        .map(std::sync::Arc::new)
                };
                let mut built = crate::world_support::WorldSupport::build(
                    doc,
                    &page.children,
                    &self.fonts,
                    allowance.saturating_sub(margin.as_ref().map_or(0, |m| m.bytes())),
                )?;
                if built.is_none() && self.camera_residency.bytes > 0 {
                    self.camera_residency
                        .reserve_frame_resources(64 * 1024 * 1024);
                    margin = if self.source_compile_context.is_some() {
                        None
                    } else {
                        crate::margin_index::MarginIndex::build(
                            doc,
                            &page.children,
                            total_allowance,
                        )?
                        .map(std::sync::Arc::new)
                    };
                    built = crate::world_support::WorldSupport::build(
                        doc,
                        &page.children,
                        &self.fonts,
                        total_allowance.saturating_sub(margin.as_ref().map_or(0, |m| m.bytes())),
                    )?;
                }
                let index = built.unwrap_or_else(crate::world_support::WorldSupport::disabled);
                let properties = self
                    .source_compile_context
                    .as_ref()
                    .map(|c| c.properties)
                    .unwrap_or_else(|| PageProperties::build(doc, &page.children));
                self.world_support = Some(crate::world_support::Cache {
                    revision,
                    page: options.page_id.clone(),
                    quantized,
                    index: std::sync::Arc::new(index),
                    margin,
                    properties,
                });
            }
        } else {
            self.world_support = None;
        }
        let world_support = self.world_support.as_ref().map(|c| c.index.clone());
        let cull_revision = world_revision.filter(|_| {
            self.source_compile_context.is_none()
                && world_support
                    .as_ref()
                    .is_some_and(|index| index.has_certificates())
        });
        if self.source_compile_context.is_none()
            && let Some(cache) = self.world_support.as_mut()
            && cache.margin.is_none()
        {
            let allowance = (64 * 1024 * 1024_usize)
                .saturating_sub(self.frame_scene.bytes())
                .saturating_sub(cache.index.bytes());
            cache.margin = crate::margin_index::MarginIndex::build(doc, &page.children, allowance)?
                .map(std::sync::Arc::new);
        }
        self.camera_residency.reserve_frame_resources(
            self.frame_scene
                .bytes()
                .saturating_add(self.world_support.as_ref().map_or(0, |c| c.bytes()))
                .saturating_add(
                    self.source_compile_context
                        .as_ref()
                        .map_or(0, |c| c.reserved_bytes),
                ),
        );
        let properties = self
            .source_compile_context
            .as_ref()
            .map(|c| c.properties)
            .or_else(|| self.world_support.as_ref().map(|c| c.properties))
            .unwrap_or_else(|| PageProperties::build(doc, &page.children));
        let margin_index = self.world_support.as_ref().and_then(|c| c.margin.clone());
        self.camera_residency.activate(
            &mut self.camera_prepare,
            self.geo_revision,
            &options.page_id,
            (options.view.x, options.view.y, options.view.zoom),
            options.raster_profile != crate::fidelity::RasterProfile::Analytic,
            &options.animation,
            prepare_viewport
                .or(viewport)
                .unwrap_or_else(|| Rect::new(0, 0, options.width, options.height)),
        );
        fn margin(doc: &Document, id: &str, parent: Transform) -> i32 {
            let n = &doc.nodes[id];
            if !n.visible {
                return 0;
            }
            let m = parent.concat(n.transform);
            crate::geometry_snapshot::effect_read_halo(doc, n, m).saturating_add(
                n.children
                    .iter()
                    .map(|id| margin(doc, id, m))
                    .max()
                    .unwrap_or(0),
            )
        }
        // These properties depend on the document and camera, not on a tile's
        // crop. Reuse them even when the next visible tile expands the geometry
        // guard. Revision/font invalidation and animation sampling retain the
        // same ownership rules as the prepared geometry cache.
        let compatible = options.raster_profile != crate::fidelity::RasterProfile::Analytic;
        let cached_metadata = self
            .camera_prepare
            .as_ref()
            .filter(|cache| {
                cache.key.0 == self.geo_revision
                    && cache.key.1 == options.page_id
                    && cache.key.2 == (options.view.x, options.view.y, options.view.zoom)
                    && cache.key.4 == compatible
                    && cache.key.5 == options.animation
            })
            .and_then(|cache| cache.metadata);
        let mut metadata = if let Some(cached) = cached_metadata {
            cached
        } else {
            let indexed = if let Some(context) = &self.source_compile_context {
                Some(context.padding)
            } else if let Some(index) = &margin_index {
                index.padding(doc, camera)?
            } else {
                None
            };
            let padding = indexed.unwrap_or_else(|| {
                page.children
                    .iter()
                    .map(|id| margin(doc, id, camera))
                    .max()
                    .unwrap_or(0)
            });
            CameraMetadata {
                padding,
                backdrop_chain: properties.backdrops.single_chain,
                foreground_only: properties.foreground_only,
                noise_guard: properties
                    .noise_extra
                    .map(|extra| padding.saturating_add(extra)),
                unmanaged_large_gaussian: None,
            }
        };
        let padding = metadata.padding;
        // This is a geometry search guard, not an allocated surface. An
        // offscreen effect must not reject every tile at a high zoom. Actual
        // surface admission follows the regional dependency walk below.
        if padding > 16_000_000 {
            return Err("GPU effect support exceeds coordinate budget".into());
        }
        let has_region = viewport.is_some();
        // This predicate depends on the whole page and linear camera, not
        // the current tile. The existing metadata invalidation also covers
        // its effects and affine-transform dependencies.
        let unmanaged_tile = has_region
            && doc.color_management.is_none()
            && properties.has_gaussian_blur
            && metadata.noise_guard.is_none()
            && options.pixel_preview.is_none()
            && options.animation.is_none()
            && !options.raster_profile.is_export()
            && if self.source_compile_context.is_none() {
                if let Some(large) = metadata.unmanaged_large_gaussian {
                    large
                } else {
                    let large = page_has_large_gaussian(doc, &page.children, camera);
                    metadata.unmanaged_large_gaussian = Some(large);
                    if cached_metadata.is_some()
                        && let Some(cache) = self.camera_prepare.as_mut()
                    {
                        cache.metadata = Some(metadata);
                    }
                    large
                }
            } else {
                page_has_large_gaussian(doc, &page.children, camera)
            };
        let mut regional_foreground = viewport.is_some_and(|region| {
            metadata.foreground_only
                && metadata.noise_guard.is_none_or(|guard| {
                    // Global pixel centres, their neighbouring taps, and the
                    // local-to-global addition must be exact binary32 values.
                    // Export doubles device coordinates; outside this certificate
                    // retain the old extents rather than change the noise hash.
                    [region.x, region.y, region.right(), region.bottom()]
                        .iter()
                        .all(|v| i64::from(*v).abs() + i64::from(guard) <= 1_048_576)
                })
        });
        let viewport = viewport.unwrap_or_else(|| Rect::new(0, 0, options.width, options.height));
        // Whole-frame exact desktop captures need the same bounded aggregate
        // allowance as regional captures. Admission depends on output extent,
        // never on whether the caller permits simplified interactive effects.
        // Source storage can aggregate many small valid paths in one visible
        // tile. Use the existing 32 MiB packet lane rather than repeatedly
        // splitting at the ordinary 8 MiB aggregate threshold. Individual
        // programs and the actual GPU storage-buffer limits stay independent.
        let large_packet = crate::preparation::native_packet_scope()
            || crate::capacity::native_source_storage()
            || options.interactive_effects
            || viewport.w > 514
            || viewport.h > 514;
        // The prepare guard defaults to this call's own viewport; a request may
        // widen it to the union of all its crops so the flattened geometry is
        // retained once per camera. Flattening is guard-dependent, so the
        // retained map is not what the tile publishes. `tile_guard` is the
        // guard `prepare=None` would use for this viewport.
        let base_prepare = prepare_viewport.unwrap_or(viewport);
        // Only an analytic SDR canvas tile may replace a wide isolated image
        // filter by a projected basis. Exports, HDR, readback and whole-frame
        // compatibility captures keep their established filter admission.
        // An image projection requires a visible, constant-radius Gaussian.
        // Without one, even computing the page's camera-space bounds is wasted.
        let project_images = properties.has_gaussian_blur
            && analytic_regions
            && unmanaged_tile
            && options.view.zoom >= 32.
            && options.raster_profile == crate::fidelity::RasterProfile::Analytic;
        let mut zoom_bounds_for_prepare = None;
        let (zoom_extent, zoom_prepare, wide_image_gaussians) =
            if properties.has_zoom || project_images {
                // Both domains share one resolved camera and scene. Independently
                // admit their actual read footprints, reusing only the geometry.
                let cacheable = self.source_compile_context.is_none()
                    && options.animation.is_none()
                    && doc.nodes.len() <= 4096;
                let cached = self
                    .camera_prepare
                    .as_ref()
                    .filter(|cache| {
                        cacheable
                            && cache.key.0 == self.geo_revision
                            && cache.key.1 == options.page_id
                            && cache.key.2 == (options.view.x, options.view.y, options.view.zoom)
                            && cache.key.4 == compatible
                            && cache.key.5 == options.animation
                    })
                    .and_then(|cache| cache.zoom_bounds.clone());
                let bounds = match cached {
                    Some(bounds) => bounds,
                    None => {
                        let paths = (self.source_compile_context.is_none()
                            && options.animation.is_none())
                        .then_some(&self.paths);
                        Arc::new(crate::dirty_region::render_bounds_map_with_paths(
                            doc,
                            &page.children,
                            camera,
                            &self.fonts,
                            paths,
                        )?)
                    }
                };
                let plan = |r| {
                    crate::zoom_support::scene_plan_with_bounds(
                        doc,
                        &page.children,
                        r,
                        &bounds,
                        project_images,
                        properties.has_zoom,
                    )
                };
                match plan(viewport) {
                    Ok(visible) if properties.has_zoom || !visible.images.is_empty() => {
                        let prepared = if viewport == base_prepare {
                            visible.extent
                        } else {
                            match plan(base_prepare) {
                                Ok(plan) => plan.extent,
                                Err(error) if properties.has_zoom => return Err(error),
                                Err(_) => visible.extent.union(base_prepare),
                            }
                        };
                        if cacheable {
                            zoom_bounds_for_prepare = Some(bounds);
                        }
                        (Some(visible.extent), Some(prepared), visible.images)
                    }
                    Err(error) if properties.has_zoom => return Err(error),
                    _ => (None, None, HashMap::new()),
                }
            } else {
                (None, None, HashMap::new())
            };
        let prepare_guard = zoom_prepare.map_or(base_prepare.expand(padding), |z| {
            z.union(base_prepare.expand(padding))
        });
        let tile_guard = zoom_extent.map_or_else(
            || viewport.expand(padding),
            |z| z.union(viewport.expand(padding)),
        );
        // Full native interaction captures share the same geometry/program
        // lifetime as regional tiles. Their exact viewport is the guard when
        // no wider tile preparation window was supplied. Camera, resources,
        // profile and animation remain part of the key.
        let cache_key = Some({
            (
                self.geo_revision,
                options.page_id.clone(),
                (options.view.x, options.view.y, options.view.zoom),
                (
                    prepare_guard.x,
                    prepare_guard.y,
                    prepare_guard.w,
                    prepare_guard.h,
                ),
                compatible,
                options.animation.clone(),
            )
        });
        let mut prepared = match (&cache_key, &mut self.camera_prepare) {
            // A pan inside the retained preparation window does not change
            // geometry. Preserve that wider guard instead of shrinking it to
            // every new request; crops still compile their own exact pixels.
            (Some(key), Some(cache)) if cache.covers(key) => {
                cache.reuses += 1;
                if cache.incomplete {
                    // The compiler owns this partial map. Keeping a cache Arc
                    // here would force make_mut to clone every retained node
                    // for a one-node edit. Move it instead; live external
                    // readers still receive normal copy-on-write protection.
                    // A failed rebuild leaves an empty, incomplete cache, so
                    // the next attempt rebuilds against the same wider guard.
                    std::mem::take(&mut cache.prepared)
                } else {
                    cache.prepared.clone()
                }
            }
            _ => Arc::new(HashMap::new()),
        };
        let partial = self.camera_prepare.as_ref().is_some_and(|cache| {
            cache.incomplete && cache_key.as_ref().is_some_and(|key| cache.covers(key))
        });
        if prepared.is_empty() || partial {
            // A retained cache may cover a wider window than this request.
            // Rebuild dirty nodes against that original guard; otherwise a
            // small crop would poison later hits in the retained outer ring.
            let prepare_guard = if partial {
                let (x, y, w, h) = self.camera_prepare.as_ref().unwrap().key.3;
                Rect::new(x, y, w, h)
            } else {
                prepare_guard
            };
            // These prepared records were visited exactly once each, with no
            // child segments to count twice. After a failed attempt the taken
            // certificate is gone and the next attempt walks the whole guard.
            let frontier = if partial {
                let cache = self.camera_prepare.as_mut().unwrap();
                let missing = std::mem::take(&mut cache.missing_leaf_roots);
                cache
                    .leaf_root_segments
                    .take()
                    .map(|segments| (segments, missing))
            } else {
                None
            };
            let mut segments = frontier.as_ref().map_or(0, |(segments, _)| *segments);
            self.line_basis.sweep(&self.paths);
            let mut root_prepares = 0;
            let mut prepare_root = |root: &str| -> Result<(), String> {
                root_prepares += 1;
                crate::geometry_snapshot::prepare_node_geometry_indexed(
                    root,
                    camera,
                    (doc, &self.fonts, prepare_guard, compatible),
                    &mut self.paths,
                    &mut self.local_strokes,
                    Arc::make_mut(&mut prepared),
                    &mut segments,
                    world_support.as_deref(),
                    None,
                    Some(&mut self.line_basis),
                )?;
                Ok(())
            };
            if let Some((_, missing)) = &frontier {
                for root in missing {
                    prepare_root(root)?;
                }
            } else {
                for root in &page.children {
                    prepare_root(root)?;
                }
            }
            let leaf_root_segments = (frontier.is_some()
                || (self.source_compile_context.is_none()
                    && page.children.iter().all(|id| {
                        let node = &doc.nodes[id];
                        node.children.is_empty()
                            && !node.mask
                            && node.effects.iter().all(|effect| !effect.visible)
                    })))
            .then_some(segments);
            if let Some(key) = &cache_key {
                if partial {
                    let cache = self.camera_prepare.as_mut().unwrap();
                    cache.prepared = prepared.clone();
                    cache.metadata = Some(metadata);
                    cache.incomplete = false;
                    cache.cull_revision = cache
                        .cull_revision
                        .zip(cull_revision)
                        .filter(|(old, new)| old.1 == new.1)
                        .map(|(_, new)| new);
                    cache.leaf_root_segments = leaf_root_segments;
                    cache.root_prepares = root_prepares;
                } else {
                    self.camera_prepare = Some(CameraPrepare {
                        key: key.clone(),
                        prepared: prepared.clone(),
                        programs: ProgramCache::default(),
                        program_guard: None,
                        fragments: fragments::FragmentCache::default(),
                        metadata: Some(metadata),
                        cull_revision,
                        zoom_bounds: None,
                        reuses: 0,
                        incomplete: false,
                        retained_nodes: 0,
                        incremental: false,
                        device_shift: None,
                        leaf_root_segments,
                        missing_leaf_roots: Default::default(),
                        root_prepares,
                    });
                }
            }
        }
        if let Some(bounds) = zoom_bounds_for_prepare
            && let Some(cache) = &mut self.camera_prepare
        {
            cache.zoom_bounds = Some(bounds);
        }
        let built_guard = self
            .camera_prepare
            .as_ref()
            .map(|cache| {
                let (x, y, w, h) = cache.key.3;
                Rect::new(x, y, w, h)
            })
            .unwrap_or(prepare_guard);
        if built_guard != tile_guard {
            // Chord replacement outside the retained guard changes flattened
            // bounds. Publishing those bounds makes a real FIG node rect follow
            // the union instead of the tile. Rebuild the emitted map, but copy
            // leaves whose support is inside this tile: their contours cannot
            // differ between the wider guard and this one.
            let crop_key = ((properties.has_zoom || project_images)
                && self.source_compile_context.is_none())
            .then(|| {
                (
                    self.geo_revision,
                    options.page_id.clone(),
                    (options.view.x, options.view.y, options.view.zoom),
                    (tile_guard.x, tile_guard.y, tile_guard.w, tile_guard.h),
                    compatible,
                    None,
                )
            });
            prepared = if let Some(hit) = crop_key
                .as_ref()
                .and_then(|key| self.camera_residency.crop(key, world_support.as_ref()))
            {
                hit
            } else {
                let mut local = HashMap::new();
                let tile_inside = i64::from(built_guard.x) <= i64::from(tile_guard.x)
                    && i64::from(built_guard.y) <= i64::from(tile_guard.y)
                    && i64::from(built_guard.x) + i64::from(built_guard.w)
                        >= i64::from(tile_guard.x) + i64::from(tile_guard.w)
                    && i64::from(built_guard.y) + i64::from(built_guard.h)
                        >= i64::from(tile_guard.y) + i64::from(tile_guard.h);
                let enclosing_geometry = (tile_inside
                    && cull_revision.is_some()
                    && self.camera_prepare.as_ref().is_some_and(|cache| {
                        !cache.incomplete && cache.cull_revision == cull_revision
                    }))
                .then_some(prepared.as_ref());
                if tile_inside
                    && enclosing_geometry.is_none()
                    && let Some(support) = world_support.as_deref()
                {
                    crate::geometry_snapshot::reuse_enclosed_leaves(
                        doc, &prepared, &mut local, support, camera, tile_guard,
                    );
                }
                let mut tile_segments = 0;
                for root in &page.children {
                    crate::geometry_snapshot::prepare_node_geometry_indexed(
                        root,
                        camera,
                        (doc, &self.fonts, tile_guard, compatible),
                        &mut self.paths,
                        &mut self.local_strokes,
                        &mut local,
                        &mut tile_segments,
                        world_support.as_deref(),
                        enclosing_geometry,
                        Some(&mut self.line_basis),
                    )?;
                }
                let local = Arc::new(local);
                if let Some(key) = crop_key {
                    self.camera_residency
                        .retain_crop(key, world_support.as_ref(), local.clone());
                }
                local
            };
        }
        let mut early_pose_leaf_chain: Option<(String, Vec<String>)> =
            if let Some(leaf_id) = pose_leaf {
                if doc.color_management.is_some()
                    || properties.has_zoom
                    || metadata.noise_guard.is_some()
                    || unmanaged_tile
                    || !wide_image_gaussians.is_empty()
                {
                    return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                }
                let Some(leaf_node) = doc.nodes.get(leaf_id) else {
                    return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                };
                if !leaf_node.visible
                    || leaf_node.mask
                    || leaf_node.outline_mask_node(false).is_some()
                    || crate::scene::selected_backdrop(&leaf_node.effects).is_some()
                {
                    return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                }
                let mut sub_stack: Vec<&str> = leaf_node
                    .render_children()
                    .iter()
                    .map(String::as_str)
                    .collect();
                let mut sub_seen = std::collections::HashSet::from([leaf_id]);
                while let Some(sub_id) = sub_stack.pop() {
                    if sub_seen.len() >= 512 || !sub_seen.insert(sub_id) {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                    let Some(sub) = doc.nodes.get(sub_id) else {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    };
                    if sub.outline_mask_node(false).is_some()
                        || crate::scene::selected_backdrop(&sub.effects).is_some()
                    {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                    sub_stack.extend(sub.render_children().iter().map(String::as_str));
                }
                let chain: Vec<String> = if let Some(index) = self
                    .render_index
                    .as_ref()
                    .filter(|idx| !idx.has_instance_slots)
                {
                    let mut rev: Vec<String> = index
                        .parents
                        .ancestors(leaf_id)
                        .map(str::to_owned)
                        .collect();
                    rev.reverse();
                    let root_id = rev.first().map(String::as_str).unwrap_or(leaf_id);
                    if index.page_of_root.get(root_id).map(String::as_str)
                        != Some(options.page_id.as_str())
                    {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                    let mut child = leaf_id;
                    for anc_id in rev.iter().rev() {
                        let Some(anc) = doc.nodes.get(anc_id) else {
                            return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                        };
                        if !anc.render_children().iter().any(|c| c == child) {
                            return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                        }
                        child = anc_id;
                    }
                    rev
                } else {
                    fn find_ancestors<'a>(
                        doc: &'a Document,
                        children: &'a [String],
                        target: &str,
                        out: &mut Vec<&'a str>,
                    ) -> bool {
                        for id in children {
                            if id == target {
                                return true;
                            }
                            if let Some(n) = doc.nodes.get(id) {
                                out.push(id.as_str());
                                if find_ancestors(doc, n.render_children(), target, out) {
                                    return true;
                                }
                                out.pop();
                            }
                        }
                        false
                    }
                    let mut raw = Vec::new();
                    if !find_ancestors(doc, &page.children, leaf_id, &mut raw) {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                    raw.into_iter().map(str::to_owned).collect()
                };
                for anc_id in &chain {
                    let Some(anc) = doc.nodes.get(anc_id) else {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    };
                    if !anc.visible
                        || anc.mask
                        || doc.mask_child(anc).is_some()
                        || anc.outline_mask_node(false).is_some()
                        || anc.effects.iter().any(|e| e.visible)
                        || !prepared.contains_key(anc_id)
                    {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                }
                Some((leaf_id.to_owned(), chain))
            } else {
                None
            };
        let unmanaged_foreground = (analytic_regions && (0.25..32.).contains(&options.view.zoom)
            || source_filter_fields)
            && !compatible
            && doc.color_management.is_none()
            && options.pixel_preview.is_none()
            && options.animation.is_none()
            && !properties.has_zoom;
        // Pose-leaf packets splice into the retained full capture. Keep the
        // capture extent on the same lattice, including sibling effect halos.
        if has_region
            && !regional_foreground
            && (doc.color_management.is_some() || unmanaged_foreground)
            && metadata.noise_guard.is_none()
        {
            regional_foreground = page.children.iter().all(|id| {
                foreground_region_supported(
                    doc,
                    id,
                    viewport,
                    &prepared,
                    crate::fidelity::coherent_samples(doc, options),
                    options.raster_profile == crate::fidelity::RasterProfile::FigmaSubpixel
                        || unmanaged_foreground,
                    gaussian_regions,
                    source_filter_fields,
                    false,
                )
            });
        }
        let backdrop_chain = metadata.backdrop_chain;
        let extent = {
            // A container's cached halo includes every descendant, including
            // effects outside this tile. Propagate the requested region down
            // the tree before admitting effect neighbourhoods into the target.
            fn required_halo(
                doc: &Document,
                id: &str,
                region: Rect,
                prepared: &HashMap<String, crate::geometry_snapshot::Prepared>,
                guard: i32,
                analytic_managed: bool,
                prune_opaque_shadow: bool,
                prune_backdrop_output: bool,
            ) -> i32 {
                let n = &doc.nodes[id];
                let Some(p) = prepared.get(id) else {
                    return 0;
                };
                let output = if prune_backdrop_output {
                    backdrop_output_bounds(n, p)
                } else {
                    p.bounds
                };
                if n.opacity <= 0. || output.intersect(region).empty() {
                    return 0;
                }
                if analytic_managed && prune_opaque_shadow && opaque_frame_shadow_candidate(doc, n)
                {
                    // Disable nested speculation during this trial traversal;
                    // failed ancestor certificates must not branch exponentially.
                    let descendants = n
                        .children
                        .iter()
                        .map(|child| {
                            required_halo(
                                doc,
                                child,
                                region,
                                prepared,
                                guard,
                                analytic_managed,
                                false,
                                prune_backdrop_output,
                            )
                        })
                        .max()
                        .unwrap_or(0);
                    // A pointwise composite can fetch the next texel even at a
                    // zero-weight bilinear corner. Include that neighbour too.
                    if opaque_interior(n, p.matrix, region.expand(descendants.saturating_add(2))) {
                        return descendants;
                    }
                }
                let own = if opaque_interior(n, p.matrix, region.expand(guard)) {
                    0
                } else {
                    if analytic_managed {
                        analytic_glass_halo(n, p.matrix, region)
                    } else {
                        None
                    }
                    .unwrap_or_else(|| crate::geometry_snapshot::effect_read_halo(doc, n, p.matrix))
                };
                own + n
                    .children
                    .iter()
                    .map(|child| {
                        required_halo(
                            doc,
                            child,
                            region.expand(own),
                            prepared,
                            guard,
                            analytic_managed,
                            prune_opaque_shadow,
                            prune_backdrop_output,
                        )
                    })
                    .max()
                    .unwrap_or(0)
            }
            let analytic_managed = doc.color_management.is_some()
                && options.raster_profile != crate::fidelity::RasterProfile::Analytic
                && backdrop_chain;
            if regional_foreground {
                viewport.expand(2)
            } else if padding == 0 {
                viewport
            } else {
                // Every root is an independent subtree, and this bound is a
                // pure maximum over them: evaluating the roots on the idle
                // cores returns the same halo as the sequential fold.
                let prepared_ref = Arc::clone(&prepared);
                let halos = parallel_root_map(shared_doc, page_index, move |doc, id| {
                    required_halo(
                        doc,
                        id,
                        viewport,
                        &prepared_ref,
                        padding,
                        analytic_managed,
                        true,
                        backdrop_chain,
                    )
                })?;
                viewport.expand(halos.into_iter().max().unwrap_or(0))
            }
        };
        // Radial source planning already includes painter/backdrop dependencies.
        // Drawing padding is not an allocation or sampling requirement.
        let extent = zoom_extent.unwrap_or(extent);
        // The emitted map above follows this tile. A retained prepare window
        // can be wider; its geometry is what can prove a sibling chain whose
        // summed support exceeds the legacy tree maximum.
        let mut emitted_guard = tile_guard;
        let proved_window = self.camera_prepare.as_ref().and_then(|cache| {
            if cache.incomplete {
                return None;
            }
            let (x, y, w, h) = cache.key.3;
            let guard = Rect::new(x, y, w, h);
            (guard != tile_guard).then(|| (guard, Arc::clone(&cache.prepared)))
        });
        let mut painter_support = if painter_support
            && has_region
            && !regional_foreground
            && wide_image_gaussians.is_empty()
        {
            // Try the tile first so a chain that already fits keeps the
            // tile-local contours. A wider proved window may then admit a
            // larger extent. Rebuild the emitted map for that extent alone:
            // the whole prepare union must not become the node rect, and a
            // tile-culled map is not proof of the outer ring. The surface
            // cap below is unchanged.
            let coherent = options.raster_profile != crate::fidelity::RasterProfile::Analytic;
            let tile_certificate = admit_painter_support(
                doc,
                &page.children,
                viewport,
                &prepared,
                tile_guard,
                extent,
                coherent,
                capture_reads,
            );
            if let Some(certificate) = tile_certificate {
                Some(certificate)
            } else if let Some((window, wide)) = proved_window {
                match admit_painter_support(
                    doc,
                    &page.children,
                    viewport,
                    &wide,
                    window,
                    extent,
                    coherent,
                    capture_reads,
                ) {
                    Some(admitted) if tile_guard.intersect(admitted.extent) != admitted.extent => {
                        let guard = admitted.extent;
                        if guard.pixels() > 16_777_216 {
                            Some(admitted)
                        } else {
                            let mut local = HashMap::new();
                            let mut segments = 0usize;
                            let window_encloses = i64::from(window.x) <= i64::from(guard.x)
                                && i64::from(window.y) <= i64::from(guard.y)
                                && i64::from(window.x) + i64::from(window.w)
                                    >= i64::from(guard.x) + i64::from(guard.w)
                                && i64::from(window.y) + i64::from(window.h)
                                    >= i64::from(guard.y) + i64::from(guard.h);
                            let enclosing_geometry = (window_encloses
                                && cull_revision.is_some()
                                && self.camera_prepare.as_ref().is_some_and(|cache| {
                                    !cache.incomplete && cache.cull_revision == cull_revision
                                }))
                            .then_some(wide.as_ref());
                            for root in &page.children {
                                crate::geometry_snapshot::prepare_node_geometry_indexed(
                                    root,
                                    camera,
                                    (doc, &self.fonts, guard, compatible),
                                    &mut self.paths,
                                    &mut self.local_strokes,
                                    &mut local,
                                    &mut segments,
                                    world_support.as_deref(),
                                    enclosing_geometry,
                                    Some(&mut self.line_basis),
                                )?;
                            }
                            let rebuilt = Arc::new(local);
                            match admit_painter_support(
                                doc,
                                &page.children,
                                viewport,
                                &rebuilt,
                                guard,
                                extent,
                                coherent,
                                capture_reads,
                            ) {
                                Some(confirmed)
                                    if guard.intersect(confirmed.extent) == confirmed.extent =>
                                {
                                    prepared = rebuilt;
                                    emitted_guard = guard;
                                    Some(confirmed)
                                }
                                _ => None,
                            }
                        }
                    }
                    _ => None,
                }
            } else {
                None
            }
        } else {
            None
        };
        let mut extent = painter_support
            .as_ref()
            .map_or(extent, |support| support.extent);
        // Unmanaged encoded-sRGB tiles do not receive the color-managed region
        // retry. A device sigma in (512, 1024] still belongs to the existing
        // regional three-box plan: the 512 whole-surface cap, the kernel
        // weights and the authored radius stay unchanged.
        if unmanaged_tile {
            gaussian_regions = true;
        }
        let analytic_eligible = analytic_regions
            && has_region
            && options.raster_profile == crate::fidelity::RasterProfile::Analytic
            && doc.color_management.is_none()
            && options.pixel_preview.is_none()
            && options.animation.is_none()
            && !properties.has_zoom
            && metadata.noise_guard.is_none();
        let analytic_tile = analytic_eligible && options.view.zoom >= 32.;
        let has_large_gaussian_region = unmanaged_tile
            && analytic_regions
            && !compatible
            && !properties.has_zoom
            && prepared.iter().any(|(id, p)| {
                let n = &doc.nodes[id];
                n.visible
                    && n.opacity > 0.
                    && !wide_image_gaussians.contains_key(id)
                    && gaussian_region_plan(n, p.matrix, viewport.intersect(p.bounds)).is_some()
            });
        if !regional_foreground && has_large_gaussian_region {
            // A focus crop can fit the whole-surface pixel budget while still
            // requiring the regional operator's wider sigma domain; prefer it
            // whenever no active backdrop affects this viewport.
            let coherent = options.raster_profile != crate::fidelity::RasterProfile::Analytic;
            if page.children.iter().all(|id| {
                foreground_region_supported(
                    doc,
                    id,
                    viewport,
                    &prepared,
                    coherent,
                    true,
                    unmanaged_tile || gaussian_regions,
                    source_filter_fields,
                    analytic_tile,
                )
            }) {
                regional_foreground = true;
                extent = viewport.expand(2);
                painter_support = None;
            }
        }
        let analytic_repair = (analytic_tile
            && extent.pixels() > viewport.expand(2).pixels().saturating_mul(4).max(1_048_576))
            || (analytic_eligible
                && options.view.zoom >= 2.
                && !regional_foreground
                && extent.pixels() > 4_194_304);
        let root_background = (!options.transparent && !options.grid && !options.checkerboard)
            .then_some(page.background.as_str());
        let analytic = analytic_repair
            .then(|| {
                analytic_regions::plan(
                    doc,
                    &page.children,
                    viewport,
                    extent,
                    &prepared,
                    root_background,
                )
            })
            .flatten();
        let display_working_set_exceeded = !properties.has_zoom
            && options.view.zoom < 32.
            && options.pixel_preview.is_none()
            && options.animation.is_none()
            && !options.raster_profile.is_export()
            && ((extent.pixels() as u64) > display_working_set_pixel_limit(options.raster_profile)
                || (extent.pixels() > SAMPLING_FIELD_PIXEL_LIMIT
                    && page_has_oversized_sampled_paint(doc, &page.children, extent, &prepared)));
        if let Some(plan) = &analytic {
            extent = plan.root;
            painter_support = None;
            regional_foreground = false;
        } else if !regional_foreground
            && (analytic_repair
                || display_working_set_exceeded
                || unmanaged_tile && extent.pixels() > 16_777_216)
        {
            // A small focus crop or inner-shadow shape can fit the 16M single-
            // surface ceiling while uniform padding pushes the multi-surface
            // working set past 1 GiB or inflates a sibling image/gradient field
            // past 64 MiB.
            let coherent = options.raster_profile != crate::fidelity::RasterProfile::Analytic;
            let proved = metadata.noise_guard.is_none()
                && page.children.iter().all(|id| {
                    foreground_region_supported(
                        doc,
                        id,
                        viewport,
                        &prepared,
                        coherent,
                        true,
                        unmanaged_tile || gaussian_regions,
                        source_filter_fields,
                        analytic_tile,
                    )
                });
            if proved {
                regional_foreground = true;
                extent = viewport.expand(2);
                // Stage rectangles were proved against the previous extent.
                painter_support = None;
            } else if display_working_set_exceeded && zoom_extent.is_none() {
                let tight = tight_display_extent(doc, &page.children, viewport, &prepared);
                if tight.pixels() < extent.pixels() {
                    extent = tight;
                    painter_support = None;
                }
            }
        }
        if extent.pixels() > 16_777_216 {
            return Err("GPU surface budget exceeded".into());
        }
        let emission_guard = (
            emitted_guard.x,
            emitted_guard.y,
            emitted_guard.w,
            emitted_guard.h,
        );
        let (mut programs, device_shift) = if cache_key.is_some() {
            self.camera_prepare
                .as_mut()
                .map(|cache| {
                    cache.program_guard = Some(emission_guard);
                    (std::mem::take(&mut cache.programs), cache.device_shift)
                })
                .unwrap_or_default()
        } else {
            (ProgramCache::default(), None)
        };
        programs.active_guard = emission_guard;
        let PainterSupport {
            backdrop_outputs,
            shadow_outputs,
            stages,
            ..
        } = painter_support.unwrap_or_else(|| PainterSupport {
            extent,
            backdrop_outputs: HashMap::new(),
            shadow_outputs: HashMap::new(),
            stages: None,
        });
        let root_input_box = stages.as_ref().map(|s| device_box(s.root_input));
        // Retained interaction geometry proves exact dirty subtrees. Keep a
        // non-overlapping frontier, never one duplicated snapshot per ancestor.
        // Painter-stage demand changes depend on siblings and retain full compilation.
        let retain_tile_fragments = retain_tile_fragments
            && has_region
            && !compatible
            && options.view.zoom < 2.
            && doc.color_management.is_none()
            && !options.interactive_effects
            && !gaussian_regions
            && !source_filter_fields
            && self.source_compile_context.is_none();
        let retain_fragments = pose_leaf.is_none()
            && (retain_tile_fragments
                || self
                    .camera_prepare
                    .as_ref()
                    .is_some_and(|cache| cache.incremental)
                || self
                    .interaction_transform_revision
                    .as_ref()
                    .is_some_and(|(_, next, _)| *next == self.geo_revision))
            && tile_demand.is_none()
            && options.animation.is_none()
            && analytic.is_none()
            && stages.is_none()
            && backdrop_outputs.is_empty()
            && shadow_outputs.is_empty();
        let mut fragments = if pose_leaf.is_some() {
            fragments::FragmentCache::default()
        } else {
            self.camera_prepare
                .as_mut()
                .map(|c| std::mem::take(&mut c.fragments))
                .unwrap_or_default()
        };
        let analytic_foreground_tile = analytic_tile && regional_foreground;
        let uniform_shadow_tiles = unmanaged_foreground && regional_foreground;
        if pose_leaf.is_none() {
            let policy = serde_json::to_string(&(
                options,
                viewport,
                extent,
                emission_guard,
                regional_foreground,
                backdrop_chain,
                gaussian_regions,
                gaussian_reduction,
                source_filter_fields,
                analytic_foreground_tile,
                uniform_shadow_tiles,
            ))
            .map_err(|e| e.to_string())?;
            fragments.select(policy, retain_fragments, retain_tile_fragments);
        }
        let fragment_targets = if retain_fragments {
            page.children
                .iter()
                .flat_map(|id| {
                    let n = &doc.nodes[id];
                    if n.render_children().is_empty() {
                        vec![id.clone()]
                    } else {
                        n.render_children().to_vec()
                    }
                })
                .collect()
        } else {
            Default::default()
        };
        // A retained interaction pose already flattened these contours. The
        // following single-threaded walk only installs the programs, in order.
        let pose_samples = pose_leaf.is_none()
            && tile_demand.is_none()
            && self
                .interaction_transform_revision
                .as_ref()
                .is_some_and(|(_, next, _)| *next == self.geo_revision)
            && options.animation.is_none()
            && analytic.is_none()
            && stages.is_none()
            && backdrop_outputs.is_empty()
            && shadow_outputs.is_empty()
            && !gaussian_regions
            && gaussian_reduction == 0
            && !source_filter_fields;
        let dense_samples = !pose_samples
            && pose_leaf.is_none()
            && tile_demand.is_none()
            && options.animation.is_none()
            && analytic.is_none()
            && stages.is_none()
            && backdrop_outputs.is_empty()
            && shadow_outputs.is_empty()
            && gaussian_reduction == 0
            && !source_filter_fields
            && prepared.len() >= 128;
        let keep_program_phase = cache_key.is_some() && self.source_compile_context.is_none();
        if pose_samples || dense_samples {
            warm_pose_area_programs(
                doc,
                &prepared,
                &mut programs,
                extent,
                emission_guard,
                options.raster_profile != crate::fidelity::RasterProfile::Analytic,
                keep_program_phase,
                device_shift,
                !pose_samples,
            )?;
        }
        let pose_leaf_plan: Option<(String, Transform, Vec<(String, Rect)>)> =
            if let Some((leaf_id, chain)) = early_pose_leaf_chain.take() {
                if analytic.is_some()
                    || stages.is_some()
                    || !backdrop_outputs.is_empty()
                    || !shadow_outputs.is_empty()
                {
                    return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                }
                let mut parent_matrix = camera;
                let mut ancestor_rects = Vec::with_capacity(chain.len());
                for anc_id in chain {
                    let Some(p) = prepared.get(&anc_id) else {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    };
                    let rect = p.bounds.intersect(extent);
                    if rect.empty() {
                        return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
                    }
                    parent_matrix = p.matrix;
                    ancestor_rects.push((anc_id, rect));
                }
                Some((leaf_id, parent_matrix, ancestor_rects))
            } else {
                None
            };
        let keep_program_phase = cache_key.is_some() && self.source_compile_context.is_none();
        if pose_leaf_plan.is_none() && (pose_samples || dense_samples) {
            warm_pose_area_programs(
                doc,
                &prepared,
                &mut programs,
                extent,
                emission_guard,
                options.raster_profile != crate::fidelity::RasterProfile::Analytic,
                keep_program_phase,
                device_shift,
                !pose_samples,
            )?;
        }
        // A whole-frame compile still visits every offscreen root only to
        // reject it on prepared bounds. A leaf's rejection reads immutable
        // inputs and returns an empty rect, which the parent's union treats as
        // the identity, so these rejections can be proved on the idle cores
        // before the painter-order walk emits the surviving roots. Regions,
        // painter stages, backdrop/shadow outputs, fragment replay and
        // Gaussian field sources keep the unchanged single-threaded walk.
        let survivors: Option<Vec<usize>> = if pose_leaf_plan.is_none()
            && page.children.len() >= PARALLEL_ROOTS
            && std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1)
                >= 2
            && !regional_foreground
            && analytic.is_none()
            && stages.is_none()
            && backdrop_outputs.is_empty()
            && shadow_outputs.is_empty()
            && !gaussian_regions
            && !source_filter_fields
            && wide_image_gaussians.is_empty()
            && !retain_fragments
        {
            let prepared_ref = Arc::clone(&prepared);
            let visible = parallel_root_map(shared_doc, page_index, move |doc, id| {
                let offscreen = |id: &str| -> bool {
                    let Some(node) = doc.nodes.get(id) else {
                        return false;
                    };
                    // An outline mask paints a projected copy of this id instead.
                    if node.outline_mask_node(false).is_some() {
                        return false;
                    }
                    if !node.visible {
                        return true;
                    }
                    let Some(entry) = prepared_ref.get(id) else {
                        return false;
                    };
                    if entry.support_culled {
                        return true;
                    }
                    if !node.render_children().is_empty() {
                        return false;
                    }
                    // The walk owns the precision-budget error; an unbounded
                    // transform must still reach it.
                    let scale = entry.matrix.max_scale();
                    if !scale.is_finite() || entry.matrix.0.iter().any(|value| value.abs() > 1e12) {
                        return false;
                    }
                    entry.bounds.intersect(extent).empty()
                };
                !offscreen(id)
            })?;
            Some(
                visible
                    .iter()
                    .enumerate()
                    .filter_map(|(index, visible)| visible.then_some(index))
                    .collect(),
            )
        } else if pose_leaf_plan.is_none()
            && !self.has_sketch_masks()
            && analytic.is_none()
            && stages.is_none()
            && backdrop_outputs.is_empty()
            && shadow_outputs.is_empty()
            && !gaussian_regions
            && !source_filter_fields
            && wide_image_gaussians.is_empty()
            && !retain_fragments
            && let Some(ws) = world_support.as_deref()
        {
            ws.visible_root_indices(&page.children, camera, extent.union(tile_guard))?
        } else {
            None
        };
        let analytic_extra_nodes = analytic
            .as_ref()
            .map(|plan| plan.extra_nodes.clone())
            .unwrap_or_default();
        if tile_demand.is_some()
            && (doc.color_management.is_some()
                || properties.has_zoom
                || metadata.noise_guard.is_some()
                || unmanaged_tile
                || analytic.is_some()
                || stages.is_some()
                || !wide_image_gaussians.is_empty())
        {
            return Err("CANONICAL_TILE_DEMAND_UNAVAILABLE".into());
        }
        let mut compiler = Compiler {
            canonical_tile_demand: tile_demand,
            cull_empty_gaussian: cull_empty_gaussian
                && regional_foreground
                && !properties.backdrops.active
                && doc.color_management.is_none()
                && analytic.is_none()
                && stages.is_none(),
            analytic_regions: analytic.map(|plan| plan.nodes),
            wide_image_gaussians,
            analytic_foreground_tile,
            uniform_shadow_tiles,
            doc,
            fonts: &self.fonts,
            paths: &mut self.paths,
            extent,
            prepared,
            compatible: options.raster_profile != crate::fidelity::RasterProfile::Analytic,
            profile: options.raster_profile,
            interactive_effects: options.interactive_effects,
            large_packet,
            gaussian_regions,
            gaussian_reduction,
            source_filter_fields,
            prune_backdrop_output: backdrop_chain,
            backdrop_outputs,
            shadow_outputs,
            stages,
            curves: scratch::take_curves(),
            area_paths: HashMap::new(),
            fragment_programs: Vec::new(),
            fragment_rebindings: Vec::new(),
            device_shift,
            keep_program_phase,
            fragments,
            fragment_targets,
            compiled_order: Vec::new(),
            programs,
            shadow_spread_paths: BTreeMap::new(),
            nodes: BTreeMap::new(),
            vertices: scratch::take_vertices(),
        };
        if let Some((leaf_id, parent_matrix, _)) = &pose_leaf_plan {
            compiler.compile_node(
                leaf_id,
                *parent_matrix,
                regional_foreground.then_some(viewport),
                false,
            )?;
            if compiler.nodes.is_empty()
                || compiler.nodes.len() > 512
                || !compiler.nodes.contains_key(leaf_id.as_str())
                || !compiler.vertices.is_empty()
                || !compiler.shadow_spread_paths.is_empty()
                || compiler.nodes.values().any(|n| {
                    n.source_filter_field.is_some()
                        || n.capture_replay.is_some()
                        || n.texture_replay.is_some()
                        || n.analytic_region.is_some()
                })
            {
                if cache_key.is_some()
                    && let Some(cache) = self.camera_prepare.as_mut()
                {
                    cache.programs = compiler.programs;
                    cache.program_guard = Some(emission_guard);
                }
                return Err(crate::error_codes::POSE_LEAF_UNAVAILABLE.into());
            }
        } else {
            match &survivors {
                Some(indices) => {
                    for &index in indices {
                        compiler.node(
                            &page.children[index],
                            camera,
                            regional_foreground.then_some(viewport),
                        )?;
                    }
                }
                None => {
                    for root in &page.children {
                        compiler.node(root, camera, regional_foreground.then_some(viewport))?;
                    }
                }
            }
        }
        for (syn_id, orig_id, crop_rect) in analytic_extra_nodes {
            let saved_node = compiler.nodes.remove(&orig_id);
            let saved_region = compiler.analytic_regions.as_mut().and_then(|regions| {
                regions.insert(
                    orig_id.clone(),
                    analytic_regions::NodeRegion {
                        input: crop_rect,
                        output: crop_rect,
                        effects: Vec::new(),
                        backdrop: None,
                        omit_shadow: false,
                    },
                )
            });
            let compile_res = compiler.compile_node(&orig_id, camera, None, false);
            let patch_node = compiler.nodes.remove(&orig_id);
            if let Some(regions) = compiler.analytic_regions.as_mut() {
                match saved_region {
                    Some(prev) => {
                        regions.insert(orig_id.clone(), prev);
                    }
                    None => {
                        regions.remove(&orig_id);
                    }
                }
            }
            if let Some(prev_node) = saved_node {
                compiler.nodes.insert(orig_id, prev_node);
            }
            compile_res?;
            if let Some(mut node) = patch_node {
                node.id = syn_id.clone();
                node.analytic_region = None;
                compiler.nodes.insert(syn_id, node);
            }
        }
        if cache_key.is_some() {
            if let Some(cache) = self.camera_prepare.as_mut() {
                cache.programs = compiler.programs;
                cache.program_guard = Some(emission_guard);
                if pose_leaf_plan.is_none() {
                    cache.fragments = compiler.fragments;
                }
            }
        }
        let mut nodes = compiler.nodes;
        if let Some(context) = &self.source_compile_context {
            if let Some(stage) = nodes.get_mut(&context.stage) {
                stage.children = (*context.stage_children).clone();
            }
        }

        if has_region
            && doc.color_management.is_some()
            && !options.interactive_effects
            && options.raster_profile == crate::fidelity::RasterProfile::FigmaSubpixel
            && root_input_box.is_none()
        {
            suffix::annotate(&mut nodes, &page.children, viewport, extent);
        }
        let coherent_samples = crate::fidelity::coherent_samples(doc, options);
        if options.raster_profile != crate::fidelity::RasterProfile::Analytic {
            let mut has_glass = false;
            for n in nodes.values_mut() {
                has_glass |= n.glass_shape.is_some()
                    && n.effects
                        .iter()
                        .any(|fx| fx.visible && fx.evaluated_glass().is_some());
                n.fill.analytic_rect = None;
                n.fill.sample_count = Some(4);
                for path in n.strokes.iter_mut().map(|s| &mut s.path).chain(
                    n.source_filter_field
                        .iter_mut()
                        .flat_map(|f| f.channels_mut().map(|m| &mut m.path)),
                ) {
                    path.analytic_rect = None;
                    path.sample_count = Some(4);
                }
            }
            // Apply this contextual omission after restoring any immutable
            // fragments. Moving the foreground lens must restore the rear one.
            if coherent_samples && has_glass {
                let mut pairs = Vec::new();
                let lists = std::iter::once(&page.children).chain(
                    nodes
                        .keys()
                        .filter_map(|id| doc.nodes.get(id))
                        .map(|n| &n.children),
                );
                for siblings in lists {
                    for pair in siblings.windows(2) {
                        let Some(lower) = nodes.get(&pair[0]) else {
                            continue;
                        };
                        let Some(upper) = nodes.get(&pair[1]) else {
                            continue;
                        };
                        if lower.rect.intersect(upper.rect).empty()
                            || crate::scene::selected_backdrop(&upper.effects).is_none()
                        {
                            continue;
                        }
                        let n = &doc.nodes[&pair[0]];
                        if let Some(front) =
                            crate::optics::next_glass_consumer(doc, n, Some(&pair[1]))
                        {
                            pairs.push((
                                pair[0].clone(),
                                pair[1].clone(),
                                crate::optics::same_glass_coverage(n, front),
                            ));
                        }
                    }
                }
                for (id, next, concealed) in pairs {
                    let n = nodes.get_mut(&id).expect("compiled optical leaf");
                    if concealed {
                        n.effects.retain(|fx| fx.kind != "glass" || !fx.visible);
                        n.capture_replay = None;
                    }
                    n.optical_prefix_next = Some(next.clone());
                    if let Some(front) = nodes.get_mut(&next) {
                        front.capture_replay = None;
                    }
                }
            }
        }
        let mut colors = BTreeMap::new();
        {
            let mut add_entry = |s: &str, force: bool| -> Result<(), String> {
                if !colors.contains_key(s)
                    && (force
                        || doc.color_management.is_some()
                        || s.starts_with("color(")
                        || s.starts_with("rgb"))
                {
                    let value = match doc.color_management {
                        Some(settings) => settings.parse_straight(s)?,
                        None => crate::color::unmanaged_straight(s)?,
                    };
                    colors.insert(s.to_owned(), value);
                }
                Ok(())
            };
            add_entry(&page.background, false)?;
            if options.checkerboard {
                add_entry("#eeeeee", false)?;
            }
            for n in nodes.values() {
                let field_paints = n
                    .source_filter_field
                    .iter()
                    .flat_map(|field| field.channels().filter_map(|mask| mask.paint.as_ref()));
                for p in n
                    .fills
                    .iter()
                    .chain(n.tint.iter())
                    .chain(n.strokes.iter().map(|s| &s.paint))
                    .chain(field_paints)
                {
                    add_entry(&p.color, false)?;
                    for s in &p.stops {
                        add_entry(&s.color, false)?;
                    }
                }
                for e in &n.effects {
                    add_entry(&e.color, e.noise.is_some())?;
                    if let Some(sc) = e
                        .noise
                        .as_ref()
                        .and_then(|np| np.secondary_color.as_deref())
                    {
                        add_entry(sc, true)?;
                    }
                }
            }
        }
        Ok(GpuScene {
            dense_paint: None,
            page_paint_rects: None,
            software_raster: options.raster_profile.is_software() && doc.color_management.is_none(),
            output: None,
            root_input_box,
            float_compositing: doc.color_management.is_some()
                || options.raster_profile == crate::fidelity::RasterProfile::Analytic,
            color_management: doc.color_management,
            colors,
            shadow_spread_paths: compiler.shadow_spread_paths,
            backdrop_samples: options.raster_profile != crate::fidelity::RasterProfile::Analytic
                && properties.backdrops.active,
            coherent_samples,
            integrated_blur: doc.color_management.is_some()
                || options.raster_profile != crate::fidelity::RasterProfile::Analytic,
            curves: compiler.curves,
            resolve: None,
            presentation: None,
            version: 7,
            width: options.width,
            height: options.height,
            extent,
            pose_leaf_ancestors: pose_leaf_plan.as_ref().map(|(_, _, anc)| anc.clone()),
            background: page.background.clone(),
            transparent: options.transparent,
            grid: options.grid,
            checkerboard: options.checkerboard && !options.transparent,
            checkerboard_size: if options.raster_profile.is_export() {
                32
            } else {
                16
            },
            view: options.view,
            roots: pose_leaf_plan.map_or_else(|| page.children.clone(), |(id, _, _)| vec![id]),
            nodes,
            vertices: compiler.vertices,
            cached_plan: std::sync::OnceLock::new(),
        })
    }
}

#[cfg(test)]
mod analytic_glass_support_tests {
    use super::*;
    use crate::{
        blend::{Pixel, Surface},
        optics::{GlassShape, field},
    };
    use serde_json::json;

    fn lens(depth: f64, refraction: f64, dispersion: f64, radius: f64) -> Node {
        serde_json::from_value(json!({"id":"lens","kind":"rectangle","width":96,"height":64,
            "radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.14}],
            "effects":[{"kind":"glass","radius":radius,"color":"#000000","opacity":1,"glass":{"depth":depth,
                "refraction":refraction,"dispersion":dispersion,"lightAngle":31.25,"lightIntensity":0.75}}]})).unwrap()
    }

    #[test]
    fn analytic_glass_support_is_smaller_without_changing_general_fallbacks() {
        let node = lens(8., 0.5, 0.3, 12.);
        let region = Rect::new(0, 0, 516, 516);
        assert_eq!(halo(&node, Transform([4., 0., 0., 4., 0., 0.])), 163);
        assert_eq!(
            analytic_glass_halo(&node, Transform([4., 0., 0., 4., 0., 0.]), region),
            Some(68)
        );
        assert!(
            analytic_glass_halo(&node, Transform([2., 0., 0., 0.75, 0.125, 0.375]), region)
                .is_some()
        );
        for matrix in [
            Transform([1., 0.2, 0., 1., 0., 0.]),
            Transform([1., 0., 0.2, 1., 0., 0.]),
            Transform([0., 1., -1., 0., 0., 0.]),
        ] {
            assert!(analytic_glass_halo(&node, matrix, region).is_none());
        }
        assert!(
            analytic_glass_halo(&node, Transform::default(), Rect::new(1_048_576, 0, 16, 16))
                .is_none()
        );
        let mut other = node.clone();
        other.smoothing = 0.5;
        assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
        other = node.clone();
        other.kind = "ellipse".into();
        assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
        other = node.clone();
        other.effects.push(node.effects[0].clone());
        assert!(analytic_glass_halo(&other, Transform::default(), region).is_none());
    }

    #[test]
    fn compiler_only_reduces_managed_integrated_glass_support() {
        let node = lens(8., 0.5, 0.3, 12.);
        for managed in [false, true] {
            for profile in ["analytic", "figmaSubpixel", "figma"] {
                let mut document = json!({"schemaVersion":5,"id":"d","name":"support",
                    "pages":[{"id":"p","name":"p","background":"#808080","children":["lens"]}],
                    "nodes":{"lens":node}});
                if managed {
                    document["colorManagement"] =
                        serde_json::to_value(crate::color::ColorSettings::default()).unwrap();
                }
                let mut engine = Engine::new();
                engine.load_document(&document.to_string()).unwrap();
                let options: RenderOptions =
                    serde_json::from_value(json!({"pageId":"p","width":32,"height":32,
                    "view":{"x":-16.125,"y":-0.375,"zoom":1},"rasterProfile":profile,"grid":false}))
                    .unwrap();
                let scene = engine.compile_gpu(&options).unwrap();
                let scale = if profile == "figma" { 2. } else { 1. };
                let viewport = Rect::new(0, 0, (32. * scale) as u32, (32. * scale) as u32);
                let matrix = Transform([scale, 0., 0., scale, -16.125 * scale, -0.375 * scale]);
                let support = if managed && profile != "analytic" {
                    analytic_glass_halo(&node, matrix, viewport).unwrap()
                } else {
                    halo(&node, matrix)
                };
                assert_eq!(
                    scene.extent,
                    viewport.expand(support),
                    "managed={managed} profile={profile}"
                );
            }
        }
    }

    #[test]
    fn camera_residency_restores_exact_geometry_after_program_pressure() {
        let mut engine = Engine::new();
        engine.load_document(r##"{"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
            "nodes":{"r":{"id":"r","kind":"ellipse","width":45,"height":25,"fills":[{"kind":"solid","color":"#e58943"}]}}}"##).unwrap();
        let options = |x| {
            serde_json::json!({
            "pageId":"p","width":96,"height":64,"view":{"x":x,"y":0.375,"zoom":1.25},"rasterProfile":"analytic"
        }).to_string()
        };
        let a = options(0.125);
        let exact = engine
            .compile_gpu_request(&a)
            .unwrap()
            .into_packet()
            .unwrap();
        let cache = engine.camera_prepare.as_mut().unwrap();
        let prepared = cache.prepared.clone();
        assert!(cache.programs.bytes > 0);
        engine.compile_gpu_request(&options(13.125)).unwrap();
        let leave = engine.camera_residency.entries.front().unwrap();
        let available = leave.1 - leave.0.programs.bytes - leave.0.fragments.bytes;
        engine
            .camera_residency
            .reserve_frame_resources(CameraResidency::LIMIT - available);
        assert_eq!(engine.camera_residency.program_trims, 1);
        assert_eq!(engine.camera_residency.evictions, 0);
        assert_eq!(engine.camera_residency.bytes, available);
        let actual = engine
            .compile_gpu_request(&a)
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(engine.camera_residency.restores, 1);
        assert!(Arc::ptr_eq(
            &prepared,
            &engine.camera_prepare.as_ref().unwrap().prepared
        ));
        assert_eq!(actual, exact);
    }

    #[test]
    fn shared_camera_prepare_matches_per_tile_compile_byte_for_byte() {
        // The union prepare guard is a superset of every per-tile guard: leaves
        // outside the tile are empty under the tile guard and cull to zero
        // under the union guard, so each tile's scene must serialize
        // identically either way. Pan/edit reuse depends on this identity.
        let mut engine = Engine::new();
        engine
            .load_document(
                &json!({"schemaVersion":5,"id":"d","name":"tiles",
                    "colorManagement":crate::color::ColorSettings::default(),
                    "pages":[{"id":"p","name":"p","background":"#808080",
                        "children":["frame","offscreen"]}],
                    "nodes":{"frame":{"id":"frame","kind":"frame","width":1200,"height":800,
                        "clip":true,"radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff"}],
                        "children":["box","lens"],
                        "effects":[{"kind":"shadow","radius":8,"y":8,"color":"#000000","opacity":0.5}]},
                        "box":{"id":"box","kind":"rectangle","width":640,"height":480,
                            "transform":[1.,0.,0.,1.,300.5,200.25],"radii":[12,12,12,12],
                            "fills":[{"kind":"solid","color":"#3777e8"}],
                            "strokes":[{"paint":{"kind":"solid","color":"#101321","opacity":0.6},
                                "width":3,"align":"inside"}]},
                        "lens":lens(8., 0.5, 0.3, 12.),
                        "offscreen":{"id":"offscreen","kind":"rectangle","width":24,"height":24,
                            "transform":[1,0,0,1,8000,8000],"fills":[{"kind":"solid","color":"#333333"}]}}})
                    .to_string(),
            )
            .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({"pageId":"p",
            "width":514,"height":514,"view":{"x":-512.,"y":-512.,"zoom":1.},
            "rasterProfile":"figmaSubpixel"}))
        .unwrap();
        let union = Rect::new(-1, -1, 1543, 1543);
        // Prime the camera cache through a neighbouring tile first.
        engine
            .compile_gpu_region(&options, Rect::new(511, 511, 514, 514), Some(union))
            .unwrap();
        assert!(engine.camera_prepare.as_ref().unwrap().prepared["offscreen"].support_culled);
        for region in [
            Rect::new(-1, -1, 514, 514),
            Rect::new(511, -1, 514, 514),
            Rect::new(255, 255, 514, 514),
        ] {
            let mut reference = Engine::new();
            reference
                .load_document(&serde_json::to_string(engine.doc.as_ref().unwrap()).unwrap())
                .unwrap();
            let legacy = reference
                .compile_gpu_region(&options, region, None)
                .unwrap();
            let shared = engine
                .compile_gpu_region(&options, region, Some(union))
                .unwrap();
            assert_eq!(
                serde_json::to_string(&legacy).unwrap(),
                serde_json::to_string(&shared).unwrap(),
                "tile {region:?} must be byte-identical under the shared prepare"
            );
        }
        let region = Rect::new(255, 255, 514, 514);
        let before = engine
            .compile_gpu_region(&options, region, Some(union))
            .unwrap()
            .into_packet()
            .unwrap();
        let hits = engine.gpu_compile_cache_stats()["hits"].as_u64().unwrap();
        let repeated = engine
            .compile_gpu_region(&options, region, Some(union))
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(before, repeated);
        let prepared = engine.camera_prepare.as_ref().unwrap().prepared.clone();
        let within = engine
            .compile_gpu_region(&options, region, Some(region))
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(before, within);
        assert!(Arc::ptr_eq(
            &prepared,
            &engine.camera_prepare.as_ref().unwrap().prepared
        ));
        assert!(engine.gpu_compile_cache_stats()["hits"].as_u64().unwrap() > hits);
        assert!(
            engine.gpu_compile_cache_stats()["bytes"].as_u64().unwrap()
                <= ProgramCache::LIMIT as u64
        );
        let mut document = engine.doc.as_ref().unwrap().clone();
        document.nodes.get_mut("frame").unwrap().transform.0[4] += 16.;
        engine
            .load_document(&serde_json::to_string(&document).unwrap())
            .unwrap();
        let changed = engine
            .compile_gpu_region(&options, region, Some(union))
            .unwrap()
            .into_packet()
            .unwrap();
        let fresh = engine
            .compile_gpu_region(&options, region, None)
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(
            changed, fresh,
            "a geometry revision must discard old compiled programs"
        );
        assert!(
            changed != before,
            "visible geometry changed after the revision"
        );
    }

    #[test]
    fn enclosed_curve_leaves_match_a_tile_local_flatten_across_a_pose() {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for i in 0..36 {
            let id = format!("v{i}");
            children.push(serde_json::Value::String(id.clone()));
            let x = (i % 12) as f64 * 48.;
            let y = (i / 12) as f64 * 40.;
            let mut node = json!({"id":id,"kind":"vector","width":30.,"height":22.,
                "transform":[1.,0.,0.,1.,x,y],
                "fills":[{"kind":"solid","color":"#3a6ea5"}],
                "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-4.,8.,28.,-6.,22.,18.]},{"line":[0.,18.]},"close"]}});
            if i % 5 == 0 {
                node["strokes"] = json!([{"paint":{"kind":"solid","color":"#111111"},"width":1.5,"align":"center"}]);
            }
            nodes.insert(id, node);
        }
        // This cubic crosses the x=512 tile boundary. It must be flattened for
        // the tile guard, not copied from the wider preparation.
        children.push(json!("edge"));
        nodes.insert("edge".into(), json!({"id":"edge","kind":"vector","width":40.,"height":24.,
            "transform":[1.,0.,0.,1.,498.5,40.],
            "fills":[{"kind":"solid","color":"#c4554a"}],
            "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-12.,16.,36.,-8.,30.,20.]},{"line":[0.,20.]},"close"]}}));
        nodes.insert(
            "board".into(),
            json!({"id":"board","kind":"frame","width":1440.,"height":400.,"clip":true,
            "fills":[{"kind":"solid","color":"#dbe8f0"}],"children":children}),
        );
        let document = json!({"schemaVersion":16,"id":"d","name":"enclosed",
            "colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
            "nodes":nodes})
        .to_string();
        let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-20.5,"y":8.25,"zoom":1.},"rasterProfile":"figmaSubpixel","transparent":true,"grid":false})).unwrap();
        let union = Rect::new(0, 0, 1026, 514);
        let regions = [Rect::new(0, 0, 514, 514), Rect::new(512, 0, 514, 514)];
        let mut shared = Engine::new();
        shared.load_document(&document).unwrap();
        shared
            .compile_gpu_region(&options, regions[0], Some(union))
            .unwrap();
        for region in regions {
            let mut reference = Engine::new();
            reference.load_document(&document).unwrap();
            let legacy = reference
                .compile_gpu_region(&options, region, None)
                .unwrap();
            let reused = shared
                .compile_gpu_region(&options, region, Some(union))
                .unwrap();
            assert_eq!(
                serde_json::to_string(&legacy).unwrap(),
                serde_json::to_string(&reused).unwrap(),
                "tile {region:?}"
            );
        }
        let shift = Transform([1., 0., 0., 1., 7.25, 3.5]);
        let mut transforms = std::collections::BTreeMap::new();
        transforms.insert("board".into(), shift);
        assert!(
            shared.apply_interaction_transforms(&transforms).unwrap(),
            "pose must stay on the retained path"
        );
        let mut reference = Engine::new();
        reference.load_document(&document).unwrap();
        reference
            .compile_gpu_region(&options, regions[0], None)
            .unwrap();
        assert!(reference.apply_interaction_transforms(&transforms).unwrap());
        for region in regions {
            let legacy = reference
                .compile_gpu_region(&options, region, None)
                .unwrap();
            let reused = shared
                .compile_gpu_region(&options, region, Some(union))
                .unwrap();
            assert_eq!(
                serde_json::to_string(&legacy).unwrap(),
                serde_json::to_string(&reused).unwrap(),
                "posed tile {region:?}"
            );
        }
    }

    #[test]
    fn sibling_filters_and_multiple_backdrops_keep_conservative_support() {
        let node = lens(8., 0.5, 0.3, 12.);
        let base = json!({"schemaVersion":5,"id":"d","name":"support",
            "pages":[{"id":"p","name":"p","background":"#808080","children":["parent"]}],
            "nodes":{"parent":{"id":"parent","kind":"frame","width":200,"height":200,
                "children":["lens","other"],"effects":[{"kind":"shadow","radius":3,"color":"#000000","opacity":0.5}]},
                "lens":node,"other":{"id":"other","kind":"rectangle","width":20,"height":20,
                    "effects":[{"kind":"noise","radius":12,"amount":0.75,"opacity":0.18,"color":"#000000"}]}}});
        let check = |value: serde_json::Value| {
            let doc: Document = serde_json::from_value(value).unwrap();
            page_backdrops(&doc, &doc.pages[0].children).single_chain
        };
        assert!(
            check(base.clone()),
            "ancestor filter is already added by tree recursion; sibling noise is pointwise"
        );
        for kind in ["blur", "shadow", "texture", "glass", "background-blur"] {
            let mut value = base.clone();
            value["nodes"]["other"]["effects"][0]["kind"] = json!(kind);
            assert!(!check(value), "sibling {kind} needs conservative support");
        }
        let mut hidden = base;
        hidden["nodes"]["other"]["effects"][0]["kind"] = json!("blur");
        hidden["nodes"]["other"]["visible"] = json!(false);
        assert!(check(hidden));
    }

    #[test]
    fn opaque_parent_uses_descendant_support_but_keeps_uncertain_edges_and_masks() {
        let mut glass = lens(8., 0.5, 0.3, 12.);
        glass.transform = Transform([1., 0., 0., 1., 200.125, 216.375]);
        let base = json!({"schemaVersion":5,"id":"d","name":"parent support",
            "colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#808080","children":["frame"]}],
            "nodes":{"frame":{"id":"frame","kind":"frame","width":300,"height":300,
                "clip":true,"radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["lens"],"effects":[{"kind":"shadow","radius":8,"y":8,"color":"#000000","opacity":0.5}]},
                "lens":glass}});
        let compile = |document: serde_json::Value, offset: f64| {
            let mut engine = Engine::new();
            engine.load_document(&document.to_string()).unwrap();
            let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":32,"height":32,
                "view":{"x":-offset-0.125,"y":-offset-0.375,"zoom":1},"rasterProfile":"figmaSubpixel"})).unwrap();
            engine.compile_gpu(&options).unwrap()
        };
        let inside = compile(base.clone(), 220.);
        assert_eq!(inside.extent, Rect::new(0, 0, 32, 32).expand(19));
        assert!(inside.nodes["frame"].effects.is_empty());
        let boundary = compile(base.clone(), 258.);
        assert!(boundary.extent.w > inside.extent.w);
        assert!(!boundary.nodes["frame"].effects.is_empty());
        for (id, field, value) in [
            ("frame", "opacity", json!(0.75)),
            ("frame", "blend", json!("multiply")),
            ("frame", "clip", json!(false)),
            ("lens", "opacity", json!(0.5)),
            ("lens", "mask", json!(true)),
        ] {
            let mut document = base.clone();
            document["nodes"][id][field] = value;
            let scene = compile(document, 220.);
            assert!(
                scene.extent.w > inside.extent.w,
                "{id}.{field} must keep conservative support"
            );
        }
        let mut complex = base;
        let fill = complex["nodes"]["frame"]["fills"][0].clone();
        complex["nodes"]["frame"]["fills"]
            .as_array_mut()
            .unwrap()
            .push(fill);
        assert!(compile(complex, 220.).extent.w > inside.extent.w);
    }

    #[test]
    fn support_contains_every_dispersion_ray_and_bilinear_neighbour() {
        for depth in [1., 8., 64., 1000.] {
            for refraction in [0., 0.5, 1.] {
                for dispersion in [0., 0.3, 1.] {
                    for matrix in [
                        Transform([1., 0., 0., 1., -16.125, -16.375]),
                        Transform([2., 0., 0., 0.75, -32.375, -12.125]),
                        Transform([-0.5, 0., 0., 1.25, 48.625, -20.375]),
                    ] {
                        let node = lens(depth, refraction, dispersion, 3.75);
                        let Some(support) =
                            analytic_glass_halo(&node, matrix, Rect::new(0, 0, 32, 32))
                        else {
                            continue;
                        };
                        let glass = node.effects[0].glass.as_ref().unwrap();
                        let blur =
                            (node.effects[0].backdrop_radius() * matrix.max_scale()).ceil() as i32;
                        let shape = GlassShape::from_node(&node).unwrap();
                        for local in [
                            [0., 0.],
                            [16., 0.],
                            [48., 0.],
                            [96., 16.],
                            [96., 64.],
                            [48., 63.75],
                            [0., 32.],
                            [48., 32.],
                            // The refraction maximum is just inside the bevel,
                            // before transition to its much smaller outer rim.
                            [1., 32.],
                            [1.125, 32.],
                            [1.5, 32.],
                            [94.5, 32.],
                            [48., 1.],
                            [31.375, 1.125],
                            [48., 1.5],
                            [48., 62.5],
                        ] {
                            let p = matrix.point(Point::new(local[0], local[1]));
                            let region = Rect::new(p.x.floor() as i32, p.y.floor() as i32, 1, 1);
                            for sample in 0..4 {
                                let values =
                                    field(region, shape, matrix, glass, Some(sample)).unwrap();
                                let phase = crate::optics::sample_offset(Some(sample)).unwrap();
                                for tap in 0..8 {
                                    let t = tap as f32 * (1_f32 / 7.) - 0.5;
                                    for channel in 0..3 {
                                        let factor = 1.
                                            + (t + (0.5 - channel as f32 * 0.5))
                                                * glass.chromatic_aberration();
                                        for axis in 0..2 {
                                            let offset = phase[axis] + values[axis] * factor;
                                            for neighbour in
                                                [offset.floor() as i32, offset.floor() as i32 + 1]
                                            {
                                                assert!(
                                                    neighbour.abs() + blur <= support,
                                                    "depth={depth} r={refraction} d={dispersion} offset={offset} support={support}"
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn support_includes_nonzero_weight_red_ray_at_the_inner_bevel_peak() {
        let node = lens(128., 1., 1., 3.75);
        let glass = node.effects[0].glass.as_ref().unwrap();
        let output = Rect::new(31, 1, 1, 1);
        let support = analytic_glass_halo(&node, Transform::default(), output).unwrap();
        let values = field(
            output,
            GlassShape::from_node(&node).unwrap(),
            Transform::default(),
            glass,
            Some(0),
        )
        .unwrap();
        let t = 6_f32 * (1_f32 / 7.) - 0.5;
        let weight = 1. - (t * 2.).abs();
        assert!(
            weight > 0.,
            "A zero-weight endpoint cannot alone demonstrate lost pixels"
        );
        let factor = 1. + (t + 0.5) * glass.chromatic_aberration();
        let offset = crate::optics::sample_offset(Some(0)).unwrap();
        let delta = offset[1] + values[1] * factor;
        let last_tap = delta.floor() as i32 + 1;
        let required = last_tap + node.effects[0].backdrop_radius().ceil() as i32;
        assert!(
            required >= 154,
            "Keep this control beyond the rejected 150px bound"
        );
        assert!(
            support >= required,
            "support={support} actual nonzero-ray support={required} displacement={} factor={factor} delta={delta}",
            values[1]
        );
    }

    #[test]
    fn cropped_filter_and_all_optical_read_operands_preserve_float_bits() {
        let output = Rect::new(0, 0, 9, 7);
        for (depth, refraction, dispersion, radius, matrix) in [
            (
                8.,
                0.5,
                0.3,
                1.,
                Transform([1., 0., 0., 1., -16.125, -0.375]),
            ),
            (
                8.,
                1.,
                1.,
                2.25,
                Transform([2., 0., 0., 2., -32.375, -1.125]),
            ),
            (
                24.,
                1.,
                1.,
                1.,
                Transform([1.25, 0., 0., 0.75, -20.625, -0.875]),
            ),
            (
                8.,
                0.,
                1.,
                3.75,
                Transform([-1., 0., 0., 1., 80.125, -0.125]),
            ),
        ] {
            let node = lens(depth, refraction, dispersion, radius);
            let required = analytic_glass_halo(&node, matrix, output).unwrap();
            let old = halo(&node, matrix);
            let make = |rect: Rect| {
                let mut image = Surface::new(rect).unwrap();
                for y in rect.y..rect.bottom() {
                    for x in rect.x..rect.right() {
                        // Extended-range, fractional-alpha data; no byte encoding.
                        image.pixels[rect.index(x, y).unwrap()] = Pixel([
                            (x.rem_euclid(19) as f32 - 3.) / 8.,
                            y.rem_euclid(13) as f32 / 16.,
                            (x - y).rem_euclid(11) as f32 / 4.,
                            0.75,
                        ]);
                    }
                }
                image
            };
            let full = make(output.expand(old + 3));
            let crop = make(output.expand(required));
            let filter_radius = node.effects[0].backdrop_radius() * matrix.max_scale();
            let full = crate::effects::linear_tent_blur(&full, filter_radius, false).unwrap();
            let crop = crate::effects::linear_tent_blur(&crop, filter_radius, false).unwrap();
            let shape = GlassShape::from_node(&node).unwrap();
            let glass = node.effects[0].glass.as_ref().unwrap();
            for sample in 0..4 {
                let af = field(full.rect, shape, matrix, glass, Some(sample)).unwrap();
                let bf = field(crop.rect, shape, matrix, glass, Some(sample)).unwrap();
                let phase = crate::optics::sample_offset(Some(sample)).unwrap();
                for y in output.y..output.bottom() {
                    for x in output.x..output.right() {
                        let ai = full.rect.index(x, y).unwrap() * 4;
                        let bi = crop.rect.index(x, y).unwrap() * 4;
                        assert_eq!(
                            af[ai..ai + 4]
                                .iter()
                                .map(|v| v.to_bits())
                                .collect::<Vec<_>>(),
                            bf[bi..bi + 4]
                                .iter()
                                .map(|v| v.to_bits())
                                .collect::<Vec<_>>()
                        );
                        for tap in 0..8 {
                            for channel in 0..3 {
                                let t = tap as f32 * (1_f32 / 7.) - 0.5;
                                let factor = 1.
                                    + (t + (0.5 - channel as f32 * 0.5))
                                        * glass.chromatic_aberration();
                                let delta =
                                    [phase[0] + af[ai] * factor, phase[1] + af[ai + 1] * factor];
                                let a = crate::material::sample(&full, x, y, delta, true);
                                let b = crate::material::sample(&crop, x, y, delta, true);
                                assert_eq!(
                                    a.0.map(f32::to_bits),
                                    b.0.map(f32::to_bits),
                                    "crop altered optical operand at {x},{y}; depth={depth} refraction={refraction}"
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod incremental_prepare_tests {
    #[test]
    fn canonical_repair_omits_only_unused_leaf_programs_at_the_original_tile_lattice() {
        let mut engine = Engine::new();
        engine.load_document(&serde_json::json!({
            "schemaVersion":1,"id":"d","name":"d",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["cover","gap","outside"]}],
            "nodes":{
                "cover":{"id":"cover","kind":"ellipse","width":36,"height":28,
                    "fills":[{"kind":"solid","color":"#5277cf"}]},
                "gap":{"id":"gap","kind":"ellipse","width":14,"height":12,"transform":[1,0,0,1,48,31],
                    "fills":[{"kind":"solid","color":"#a34951"}]},
                "outside":{"id":"outside","kind":"group","width":36,"height":28,
                    "transform":[1,0,0,1,70,54],"children":["other"]},
                "other":{"id":"other","kind":"ellipse","width":36,"height":28,
                    "fills":[{"kind":"solid","color":"#487b62"}]}
            }
        }).to_string()).unwrap();
        let options = engine
            .parse_options(serde_json::json!({
                "pageId":"p","width":128,"height":96,"view":{"x":0.125,"y":0.375,"zoom":1},
                "rasterProfile":"analytic"
            }))
            .unwrap();
        let viewport = Rect::new(0, 0, 128, 96);
        let full = engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                false,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        let patch = engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                false,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                Some(CanonicalTileDemand {
                    bounds: Rect::new(0, 0, 42, 36),
                    parts: None,
                }),
                false,
                None,
            )
            .unwrap();
        assert_eq!(patch.output, full.output);
        assert_eq!(patch.extent, full.extent);
        assert_eq!(patch.nodes["cover"].rect, full.nodes["cover"].rect);
        assert_eq!(
            serde_json::to_value(&patch.nodes["cover"]).unwrap(),
            serde_json::to_value(&full.nodes["cover"]).unwrap()
        );
        assert!(full.nodes.contains_key("outside"));
        assert!(full.nodes.contains_key("other"));
        assert!(!patch.nodes.contains_key("outside"));
        assert!(!patch.nodes.contains_key("other"));
        assert!(patch.curves.len() < full.curves.len());
        let parts = [Rect::new(0, 0, 42, 36), Rect::new(71, 50, 37, 37)];
        let bounds = parts[0].union(parts[1]);
        let compile = |engine: &mut Engine, parts| {
            engine
                .compile_gpu_region_impl(
                    &options,
                    viewport,
                    Some(viewport),
                    false,
                    false,
                    false,
                    false,
                    0,
                    false,
                    false,
                    false,
                    Some(CanonicalTileDemand { bounds, parts }),
                    false,
                    None,
                )
                .unwrap()
        };
        let enclosing = compile(&mut engine, None);
        let separated = compile(&mut engine, Some(parts));
        assert!(enclosing.nodes.contains_key("gap"));
        assert!(!separated.nodes.contains_key("gap"));
        assert!(separated.nodes.contains_key("other"));
        assert_eq!(separated.output, enclosing.output);
        assert_eq!(separated.extent, enclosing.extent);
        assert_eq!(separated.nodes["cover"].rect, enclosing.nodes["cover"].rect);
    }

    #[test]
    fn capture_culls_a_stroke_only_gaussian_only_beyond_the_complete_kernel() {
        let mut engine = Engine::new();
        engine
            .load_document(
                &serde_json::json!({
                    "schemaVersion":18,"id":"d","name":"d",
                    "pages":[{"id":"p","name":"p","background":"#ffffff","children":["rim"]}],
                    "nodes":{"rim":{"id":"rim","kind":"rectangle","width":180,"height":160,
                        "strokes":[{"paint":{"kind":"solid","color":"#000000"},"width":4}],
                        "effects":[{"kind":"gaussian-blur","radius":8,"color":"#000000"}]}}
                })
                .to_string(),
            )
            .unwrap();
        let options = engine
            .parse_options(serde_json::json!({
                "pageId":"p","width":36,"height":36,"view":{"x":0,"y":0,"zoom":4},
                "rasterProfile":"analytic"
            }))
            .unwrap();
        let compile = |engine: &mut Engine, viewport, cull| {
            engine
                .compile_gpu_region_impl(
                    &options,
                    viewport,
                    Some(viewport),
                    true,
                    false,
                    false,
                    false,
                    0,
                    false,
                    true,
                    false,
                    None,
                    cull,
                    None,
                )
                .unwrap()
        };
        let middle = Rect::new(316, 278, 36, 36);
        assert!(
            compile(&mut engine, middle, false)
                .nodes
                .contains_key("rim")
        );
        assert!(!compile(&mut engine, middle, true).nodes.contains_key("rim"));
        assert!(
            compile(&mut engine, Rect::new(0, 28, 36, 36), true)
                .nodes
                .contains_key("rim")
        );
    }

    #[test]
    fn pose_leaf_matches_full_capture_node_curves_and_ancestor_rects() {
        let mut engine = Engine::new();
        engine.load_document(&serde_json::json!({
            "schemaVersion":18,"id":"d","name":"d",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["bg","grp"]},
                "bg":{"id":"bg","kind":"rectangle","width":160,"height":120,"fills":[{"kind":"solid","color":"#eeeeee"}],
                    "effects":[{"kind":"blur","radius":12,"color":"#000000"}]},
                "grp":{"id":"grp","kind":"group","width":100,"height":80,"children":["leaf"]},
                "leaf":{"id":"leaf","kind":"ellipse","width":32,"height":24,"transform":[1,0,0,1,20.25,14.75],
                    "fills":[{"kind":"solid","color":"#3366cc"}]}
            }
        }).to_string()).unwrap();
        let options = engine
            .parse_options(serde_json::json!({
                "pageId":"p","width":160,"height":120,"view":{"x":0.125,"y":0.375,"zoom":1},
                "rasterProfile":"analytic"
            }))
            .unwrap();
        let viewport = Rect::new(0, 0, 160, 120);
        let full = engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        let pose = std::collections::BTreeMap::from([(
            "leaf".to_owned(),
            crate::math::Transform([1., 0., 0., 1., 42.6, 31.4]),
        )]);
        assert!(engine.apply_interaction_transforms(&pose).unwrap());
        let leaf = engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                Some("leaf"),
            )
            .unwrap();
        let moved_full = engine
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        assert_eq!(leaf.nodes.len(), 1);
        assert_eq!(leaf.extent, moved_full.extent);
        assert_eq!(leaf.output, moved_full.output);
        let anc = leaf.pose_leaf_ancestors.as_ref().unwrap();
        assert_eq!(anc.len(), 2);
        for (id, rect) in anc {
            assert_eq!(*rect, moved_full.nodes[id].rect);
        }
        let a = &leaf.nodes["leaf"];
        let b = &moved_full.nodes["leaf"];
        assert_eq!(a.rect, b.rect);
        assert_eq!(a.matrix, b.matrix);
        let aa = a.fill.area.as_ref().unwrap();
        let ba = b.fill.area.as_ref().unwrap();
        assert_eq!(aa.count, ba.count);
        assert_eq!(
            &leaf.curves[aa.first as usize * 4..(aa.first + aa.count) as usize * 4],
            &moved_full.curves[ba.first as usize * 4..(ba.first + ba.count) as usize * 4],
        );
        assert!(leaf.curves.len() < full.curves.len());
    }

    #[test]
    fn sketch_mask_owner_group_retains_pose_and_matches_full_compile_and_pixels() {
        let make_doc = |tx: f64, ty: f64| {
            serde_json::json!({
            "schemaVersion":18,"id":"mask-owner","name":"mask-owner",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["bg","hero","top"]},
                "bg":{"id":"bg","kind":"rectangle","width":160,"height":120,"fills":[{"kind":"solid","color":"#eeeeee"}]},
                "hero":{"id":"hero","kind":"group","width":60,"height":40,"transform":[1,0,0,1,tx,ty],"children":["shape","fill"]},
                "shape":{"id":"shape","kind":"ellipse","width":60,"height":40,"mask":true,"maskType":"shape",
                    "fills":[{"kind":"solid","color":"#224488"}]},
                "fill":{"id":"fill","kind":"rectangle","width":60,"height":40,
                    "fills":[{"kind":"solid","color":"#cc4422"}]},
                "top":{"id":"top","kind":"rectangle","width":20,"height":20,"transform":[1,0,0,1,120,10],
                    "fills":[{"kind":"solid","color":"#11aa55"}]}
            }
        }).to_string()
        };
        let mut live = Engine::new();
        live.load_document(&make_doc(10.0, 12.0)).unwrap();
        let options = live
            .parse_options(serde_json::json!({
                "pageId":"p","width":160,"height":120,"view":{"x":0,"y":0,"zoom":1},
                "rasterProfile":"analytic"
            }))
            .unwrap();
        let viewport = Rect::new(0, 0, 160, 120);
        let _initial = live
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                false,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        let pose = std::collections::BTreeMap::from([(
            "hero".to_owned(),
            crate::math::Transform([1., 0., 0., 1., 34.5, 27.25]),
        )]);
        assert!(live.apply_interaction_transforms(&pose).unwrap());
        let subtree = live
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                true,
                false,
                None,
                false,
                Some("hero"),
            )
            .unwrap();
        let moved_full = live
            .compile_gpu_region_impl(
                &options,
                viewport,
                Some(viewport),
                true,
                false,
                false,
                false,
                0,
                false,
                true,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        let mut fresh = Engine::new();
        fresh.load_document(&make_doc(34.5, 27.25)).unwrap();
        let live_rgba = live.render(&options).unwrap();
        let fresh_rgba = fresh.render(&options).unwrap();
        assert_eq!(
            live_rgba, fresh_rgba,
            "retained mask-owner pose must match fresh render bit-for-bit"
        );
        assert!(subtree.nodes.len() > 1 && subtree.nodes.contains_key("hero"));
        assert!(subtree.nodes.len() < moved_full.nodes.len());
        assert_eq!(subtree.extent, moved_full.extent);
        let anc = subtree.pose_leaf_ancestors.as_ref().unwrap();
        assert_eq!(anc.len(), 1);
        assert_eq!(anc[0], ("board".to_owned(), moved_full.nodes["board"].rect));
        for (id, a) in &subtree.nodes {
            let b = &moved_full.nodes[id];
            assert_eq!(a.rect, b.rect);
            assert_eq!(a.matrix, b.matrix);
            if let (Some(aa), Some(ba)) = (&a.fill.area, &b.fill.area) {
                assert_eq!(aa.count, ba.count);
                assert_eq!(
                    &subtree.curves[aa.first as usize * 4..(aa.first + aa.count) as usize * 4],
                    &moved_full.curves[ba.first as usize * 4..(ba.first + ba.count) as usize * 4],
                );
            }
        }
    }

    #[test]
    fn sketch_mask_owner_pose_rejects_outer_mask_ancestor_and_backdrop_subtree() {
        let mut nested = Engine::new();
        nested.load_document(&serde_json::json!({
            "schemaVersion":18,"id":"nested-mask","name":"nested-mask",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["outer"]}],
            "nodes":{
                "outer":{"id":"outer","kind":"group","width":160,"height":120,"children":["outer_mask","hero"]},
                "outer_mask":{"id":"outer_mask","kind":"rectangle","width":160,"height":120,"mask":true,"maskType":"shape",
                    "fills":[{"kind":"solid","color":"#eeeeee"}]},
                "hero":{"id":"hero","kind":"group","width":60,"height":40,"children":["shape","fill"]},
                "shape":{"id":"shape","kind":"ellipse","width":60,"height":40,"mask":true,"maskType":"shape",
                    "fills":[{"kind":"solid","color":"#224488"}]},
                "fill":{"id":"fill","kind":"rectangle","width":60,"height":40,
                    "fills":[{"kind":"solid","color":"#cc4422"}]}
            }
        }).to_string()).unwrap();
        let pose = std::collections::BTreeMap::from([(
            "hero".to_owned(),
            crate::math::Transform([1., 0., 0., 1., 12., 8.]),
        )]);
        assert!(!nested.apply_interaction_transforms(&pose).unwrap());

        let mut with_backdrop = Engine::new();
        with_backdrop.load_document(&serde_json::json!({
            "schemaVersion":18,"id":"backdrop-sub","name":"backdrop-sub",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":160,"height":120,"clip":true,"children":["grp"]},
                "grp":{"id":"grp","kind":"group","width":60,"height":40,"children":["glass"]},
                "glass":{"id":"glass","kind":"rectangle","width":60,"height":40,
                    "effects":[{"id":"fx1","kind":"background-blur","radius":8,"color":"#000000","opacity":1,"x":0,"y":0,"spread":0,"visible":true}]}
            }
        }).to_string()).unwrap();
        let options = with_backdrop
            .parse_options(serde_json::json!({
                "pageId":"p","width":160,"height":120,"view":{"x":0,"y":0,"zoom":1},
                "rasterProfile":"analytic"
            }))
            .unwrap();
        let err = match with_backdrop.compile_gpu_region_impl(
            &options,
            Rect::new(0, 0, 160, 120),
            Some(Rect::new(0, 0, 160, 120)),
            true,
            false,
            false,
            false,
            0,
            false,
            false,
            false,
            None,
            false,
            Some("grp"),
        ) {
            Err(err) => err,
            Ok(_) => panic!("expected POSE_LEAF_UNAVAILABLE"),
        };
        assert_eq!(err, "POSE_LEAF_UNAVAILABLE");
    }

    use super::*;
    use serde_json::json;
    fn document() -> serde_json::Value {
        json!({"schemaVersion":5,"id":"incremental","name":"incremental",
          "colorManagement":crate::color::ColorSettings::default(),
          "pages":[{"id":"p","name":"p","background":"#ffffff","children":["frame","fixed"]}],
          "nodes":{
            "frame":{"id":"frame","kind":"frame","width":900,"height":600,"clip":true,
              "transform":[1,0,0,1,10.25,12.5],"children":["moving","sibling"],"blend":"multiply",
              "effects":[{"kind":"background-blur","radius":8,"color":"#000000"}],"fills":[{"kind":"solid","color":"#ffffff"}]},
            "moving":{"id":"moving","kind":"rectangle","width":80,"height":60,"transform":[1,0,0,1,20,30],
              "radii":[8,8,8,8],"fills":[{"kind":"solid","color":"#0099ff"}]},
            "sibling":{"id":"sibling","kind":"rectangle","width":75,"height":90,"transform":[1,0,0,1,170,100],
              "fills":[{"kind":"solid","color":"#ff9900"}]},
            "fixed":{"id":"fixed","kind":"rectangle","width":90,"height":100,"transform":[1,0,0,1,950,120],
              "fills":[{"kind":"solid","color":"#336699"}]}}})
    }
    fn large_document() -> serde_json::Value {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for i in 0..3500 {
            let id = format!("node-{i:05}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"rectangle","width":5,"height":5,
                "transform":[1,0,0,1,(i%80)*8,(i/80)*8],
                "fills":[{"kind":"solid","color":"#527acc"}],
                "strokes":[{"width":0.5,"paint":{"kind":"solid","color":"#203040"}}]}),
            );
        }
        json!({"schemaVersion":1,"id":"large-prepare","name":"Large prepare",
            "pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],"nodes":nodes})
    }
    #[test]
    fn page_background_support_is_unculled_and_camera_revision_fenced() {
        let mut doc = document();
        doc["nodes"]["frame"]["clip"] = json!(false);
        doc["nodes"]["moving"]["transform"] = json!([1, 0, 0, 1, -900, 30]);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let mut options = json!({"pageId":"p","width":64,"height":64,"view":{"x":0,"y":0,"zoom":2},
            "grid":false,"transparent":false,"rasterProfile":"figmaSubpixel","gpuPageBackground":true,"gpuViewport":{"x":500000,"y":0,"w":64,"h":64}});
        let first = engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .page_paint_rects
            .unwrap();
        // Child outside the frame and another offscreen root both participate.
        assert_eq!(first.len(), 2);
        assert!(first[0][0] < -1700.);
        assert!(first[1][2] > 2000.);
        options["view"]["x"] = json!(17);
        options["view"]["y"] = json!(-9);
        let moved = engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .page_paint_rects
            .unwrap();
        for (a, b) in first.iter().zip(&moved) {
            assert_eq!(*b, [a[0] + 17., a[1] - 9., a[2] + 17., a[3] - 9.]);
        }
        doc["nodes"]["fixed"]["transform"] = json!([1, 0, 0, 1, 2000, 120]);
        engine.load_document(&doc.to_string()).unwrap();
        let changed = engine
            .compile_gpu_request(&options.to_string())
            .unwrap()
            .page_paint_rects
            .unwrap();
        assert!(changed[1][0] > 3900.);
        options["transparent"] = json!(true);
        assert!(
            engine
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .page_paint_rects
                .is_none()
        );
        options["transparent"] = json!(false);
        options["grid"] = json!(true);
        assert!(
            engine
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .page_paint_rects
                .is_none()
        );
    }
    #[test]
    fn render_root_scope_matches_hidden_document_without_mutating_source() {
        for profile in ["analytic", "figmaSubpixel"] {
            let doc = document();
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let options = json!({"pageId":"p","width":128,"height":128,"view":{"x":3.125,"y":-2.25,"zoom":0.5},
                "transparent":true,"grid":false,"rasterProfile":profile});
            let before = engine
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .into_packet()
                .unwrap();
            let mut selected = options.clone();
            selected["gpuRoots"] = json!(["frame"]);
            let actual = engine
                .compile_gpu_request(&selected.to_string())
                .unwrap()
                .into_packet()
                .unwrap();
            let mut hidden = doc.clone();
            hidden["nodes"]["fixed"]["visible"] = json!(false);
            let mut reference = Engine::new();
            reference.load_document(&hidden.to_string()).unwrap();
            assert_eq!(
                actual,
                reference
                    .compile_gpu_request(&options.to_string())
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
            assert_eq!(
                before,
                engine
                    .compile_gpu_request(&options.to_string())
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
            selected["gpuRoots"] = json!(["moving"]);
            assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
            selected["gpuRoots"] = json!(["frame", "frame"]);
            assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
        }
    }
    #[test]
    fn neutral_group_scope_is_opt_in_and_keeps_world_geometry_and_source_intact() {
        let mut doc = document();
        doc["pages"][0]["children"] = json!(["frame"]);
        doc["nodes"]["frame"]["kind"] = json!("group");
        doc["nodes"]["frame"]["blend"] = json!("normal");
        doc["nodes"]["frame"]["clip"] = json!(false);
        doc["nodes"]["frame"]["fills"] = json!([]);
        doc["nodes"]["frame"]["effects"] = json!([]);
        doc["nodes"]["frame"]["children"] = json!(["moving", "sibling", "fixed"]);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = json!({"pageId":"p","width":128,"height":128,"view":{"x":3.125,"y":-2.25,"zoom":0.5},"transparent":true,"grid":false,"rasterProfile":"figmaSubpixel"});
        let before = engine.compile_gpu_request(&options.to_string()).unwrap();
        let pose = before.nodes["moving"].matrix;
        let packet = before.into_packet().unwrap();
        let mut selected = options.clone();
        selected["gpuRoots"] = json!(["moving"]);
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
        selected["gpuNeutralPageGroup"] = json!(true);
        let actual = engine.compile_gpu_request(&selected.to_string()).unwrap();
        assert_eq!(actual.nodes["moving"].matrix, pose);
        let mut hidden = doc.clone();
        hidden["nodes"]["fixed"]["visible"] = json!(false);
        hidden["nodes"]["sibling"]["visible"] = json!(false);
        let mut reference = Engine::new();
        reference.load_document(&hidden.to_string()).unwrap();
        assert_eq!(
            actual.into_packet().unwrap(),
            reference
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .into_packet()
                .unwrap()
        );
        assert_eq!(
            packet,
            engine
                .compile_gpu_request(&options.to_string())
                .unwrap()
                .into_packet()
                .unwrap()
        );
        for field in ["clip", "opacity", "fills", "effects"] {
            let mut changed = doc.clone();
            changed["nodes"]["frame"][field] = match field {
                "clip" => json!(true),
                "opacity" => json!(0.5),
                "fills" => json!([{"kind":"solid","color":"#ffffff"}]),
                _ => json!([{"kind":"blur","radius":2,"color":"#000000"}]),
            };
            engine.load_document(&changed.to_string()).unwrap();
            assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
        }
        let mut masked = doc.clone();
        masked["nodes"]["fixed"]["mask"] = json!(true);
        engine.load_document(&masked.to_string()).unwrap();
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
        engine.load_document(&doc.to_string()).unwrap();
        selected["rasterProfile"] = json!("analytic");
        assert!(engine.compile_gpu_request(&selected.to_string()).is_err());
    }
    #[test]
    fn partial_prepare_reuses_large_map_without_changing_packets() {
        for profile in ["analytic", "figmaSubpixel"] {
            let mut doc = large_document();
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let options: RenderOptions =
                serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
                "view":{"x":0.125,"y":0.375,"zoom":1.25},"rasterProfile":profile}))
                .unwrap();
            let guard = Rect::new(-1, -1, 1100, 900);
            let region = Rect::new(-1, -1, 514, 514);
            engine
                .compile_gpu_region(&options, region, Some(guard))
                .unwrap();
            assert_eq!(engine.camera_prepare.as_ref().unwrap().prepared.len(), 3500);
            for i in 1..=3 {
                let transform = Transform([1., 0., 0., 1., i as f64 * 0.375, 0.125]);
                doc["nodes"]["node-00000"]["transform"] = json!(transform);
                assert!(
                    engine
                        .apply_interaction_transforms(
                            &[("node-00000".into(), transform)].into_iter().collect()
                        )
                        .unwrap()
                );
                let cache = engine.camera_prepare.as_ref().unwrap();
                assert_eq!(cache.prepared.len(), 3499);
                // Do not retain an Arc here: a live external reader legitimately
                // requires copy-on-write. The production compiler owns this map.
                let allocation = Arc::as_ptr(&cache.prepared);
                let actual = engine
                    .compile_gpu_region(&options, region, Some(region))
                    .unwrap()
                    .into_packet()
                    .unwrap();
                let mut fresh = Engine::new();
                fresh.load_document(&doc.to_string()).unwrap();
                assert_eq!(
                    actual,
                    fresh
                        .compile_gpu_region(&options, region, Some(guard))
                        .unwrap()
                        .into_packet()
                        .unwrap()
                );
                assert_eq!(
                    allocation,
                    Arc::as_ptr(&engine.camera_prepare.as_ref().unwrap().prepared),
                    "a one-node translation must not clone all 3499 retained records"
                );
                // The rebuilt map must retain the original outer guard, even
                // when its first consumer requests only the inner crop.
                let outer = Rect::new(511, -1, 514, 514);
                assert_eq!(
                    engine
                        .compile_gpu_region(&options, outer, Some(guard))
                        .unwrap()
                        .into_packet()
                        .unwrap(),
                    fresh
                        .compile_gpu_region(&options, outer, Some(guard))
                        .unwrap()
                        .into_packet()
                        .unwrap()
                );
            }
        }
    }
    #[test]
    fn partial_prepare_preserves_a_live_shared_reader() {
        let mut doc = large_document();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":96,"height":96,
            "view":{"x":0.125,"y":0.375,"zoom":1.25}}))
            .unwrap();
        engine.compile_gpu(&options).unwrap();
        let transform = Transform([1., 0., 0., 1., 0.375, 0.125]);
        doc["nodes"]["node-00000"]["transform"] = json!(transform);
        assert!(
            engine
                .apply_interaction_transforms(
                    &[("node-00000".into(), transform)].into_iter().collect()
                )
                .unwrap()
        );
        let reader = engine.camera_prepare.as_ref().unwrap().prepared.clone();
        assert_eq!(reader.len(), 3499);
        assert!(!reader.contains_key("node-00000"));
        let actual = engine.compile_gpu(&options).unwrap().into_packet().unwrap();
        let mut fresh = Engine::new();
        fresh.load_document(&doc.to_string()).unwrap();
        assert_eq!(
            actual,
            fresh.compile_gpu(&options).unwrap().into_packet().unwrap()
        );
        assert_eq!(reader.len(), 3499);
        assert!(!reader.contains_key("node-00000"));
        assert!(!Arc::ptr_eq(
            &reader,
            &engine.camera_prepare.as_ref().unwrap().prepared
        ));
    }
    #[test]
    fn partial_prepare_failure_retries_without_reusing_unfinished_geometry() {
        let mut doc = large_document();
        doc["nodes"]["parent"] = json!({"id":"parent","kind":"group","width":1,"height":1,
            "transform":[10000000,0,0,10000000,0,0],"children":["node-00000"]});
        doc["pages"][0]["children"][0] = json!("parent");
        doc["nodes"]["node-00000"]["transform"] = json!([1, 0, 0, 1, 99999, 0]);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":96,"height":96,
            "view":{"x":0,"y":0,"zoom":1}}))
            .unwrap();
        engine.compile_gpu(&options).unwrap();
        // Locally valid transforms can exceed the composed precision budget.
        // Two failed compilations must not certify a half-prepared cache.
        let invalid = Transform([1., 0., 0., 1., 100001., 0.]);
        assert!(
            engine
                .apply_interaction_transforms(
                    &[("node-00000".into(), invalid)].into_iter().collect()
                )
                .unwrap()
        );
        for _ in 0..2 {
            assert_eq!(
                engine.compile_gpu(&options).err().unwrap(),
                "Composed transform exceeds precision budget"
            );
            assert!(engine.camera_prepare.as_ref().unwrap().incomplete);
        }
        let valid = Transform([1., 0., 0., 1., 99998., 0.]);
        assert!(
            engine
                .apply_interaction_transforms(&[("node-00000".into(), valid)].into_iter().collect())
                .unwrap()
        );
        doc["nodes"]["node-00000"]["transform"] = json!(valid);
        let actual = engine.compile_gpu(&options).unwrap().into_packet().unwrap();
        let mut fresh = Engine::new();
        fresh.load_document(&doc.to_string()).unwrap();
        assert_eq!(
            actual,
            fresh.compile_gpu(&options).unwrap().into_packet().unwrap()
        );
        assert!(!engine.camera_prepare.as_ref().unwrap().incomplete);
    }
    #[test]
    fn translation_keeps_unaffected_geometry_and_matches_fresh_packets() {
        for profile in ["analytic", "figmaSubpixel"] {
            let mut doc = document();
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let options: RenderOptions =
                serde_json::from_value(json!({"pageId":"p","width":514,"height":514,
                "view":{"x":0.125,"y":0.375,"zoom":1.2},"rasterProfile":profile}))
                .unwrap();
            let guard = Rect::new(-1, -1, 1600, 900);
            engine
                .compile_gpu_region(&options, Rect::new(-1, -1, 514, 514), Some(guard))
                .unwrap();
            let fixed = engine.camera_prepare.as_ref().unwrap().prepared["fixed"]
                .fill
                .clone();
            let sibling = engine.camera_prepare.as_ref().unwrap().prepared["sibling"]
                .fill
                .clone();
            for i in 1..=5 {
                doc["nodes"]["moving"]["transform"] =
                    json!([1, 0, 0, 1, 20. + i as f64 * 0.375, 30. - i as f64 * 0.25]);
                let patch =
                    serde_json::from_value(json!({"nodes":{"moving":doc["nodes"]["moving"]}}))
                        .unwrap();
                let damage = engine.apply_document_patch_with_damage(&patch).unwrap();
                assert_eq!(damage.translation_only, Some(true));
                assert!(engine.camera_prepare.as_ref().unwrap().incomplete);
                for x in [-1, 511, 1023] {
                    let region = Rect::new(x, -1, 514, 514);
                    let actual = engine
                        .compile_gpu_region(
                            &options,
                            region,
                            Some(if x == -1 { region } else { guard }),
                        )
                        .unwrap()
                        .into_packet()
                        .unwrap();
                    let mut fresh = Engine::new();
                    fresh.load_document(&doc.to_string()).unwrap();
                    let expected = fresh
                        .compile_gpu_region(&options, region, Some(guard))
                        .unwrap()
                        .into_packet()
                        .unwrap();
                    assert_eq!(actual, expected, "profile={profile},step={i},tile={x}");
                }
                let cache = engine.camera_prepare.as_ref().unwrap();
                assert!(Arc::ptr_eq(&fixed, &cache.prepared["fixed"].fill));
                assert!(Arc::ptr_eq(&sibling, &cache.prepared["sibling"].fill));
                assert!(cache.retained_nodes >= 2);
            }
            // Material edits retain exact coverage, but never the old paint.
            doc["nodes"]["moving"]["fills"][0]["color"] = json!("#ff00ff");
            let patch =
                serde_json::from_value(json!({"nodes":{"moving":doc["nodes"]["moving"]}})).unwrap();
            assert_eq!(
                engine
                    .apply_document_patch_with_damage(&patch)
                    .unwrap()
                    .translation_only,
                None
            );
            assert!(engine.camera_prepare.is_some());
            let mut fresh = Engine::new();
            fresh.load_document(&doc.to_string()).unwrap();
            let region = Rect::new(-1, -1, 514, 514);
            assert_eq!(
                engine
                    .compile_gpu_region(&options, region, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap(),
                fresh
                    .compile_gpu_region(&options, region, Some(guard))
                    .unwrap()
                    .into_packet()
                    .unwrap()
            );
        }
    }
}

#[cfg(test)]
mod program_identity_tests {
    use super::*;

    #[test]
    fn coverage_fingerprint_matches_the_original_word_stream() {
        use std::hash::{Hash, Hasher};

        let words = [
            0.,
            -0.,
            f32::from_bits(0x7fc0_0081),
            -1.,
            4.,
            0.125,
            f32::MAX,
        ];
        for size in [0, 1, 2, 3, 7, 8, 31, 257, 16_384] {
            let data: Vec<_> = words.into_iter().cycle().take(size).collect();
            let mut reference = std::collections::hash_map::DefaultHasher::new();
            data.len().hash(&mut reference);
            for value in &data {
                value.to_bits().hash(&mut reference);
            }
            let actual = CachedProgram::new(
                crate::area_program::AreaProgram {
                    rect: Rect::default(),
                    data,
                },
                None,
            );
            assert_eq!(
                actual.fingerprint,
                reference.finish(),
                "{size} coverage words"
            );
        }
    }

    #[test]
    fn colliding_hashes_still_compare_all_float_bits() {
        let make = |data| {
            ProgramIdentity(Arc::new(CachedProgram {
                program: crate::area_program::AreaProgram {
                    rect: Rect::default(),
                    data,
                },
                fingerprint: 7,
                phase_contours: None,
            }))
        };
        let a = make(vec![0., 1.]);
        let equal = make(vec![0., 1.]);
        let signed = make(vec![-0., 1.]);
        let different = make(vec![0., 2.]);
        let mut map = HashMap::new();
        map.insert(a.clone(), 1);
        assert_eq!(map.get(&a), Some(&1));
        assert_eq!(map.get(&equal), Some(&1));
        assert!(map.get(&signed).is_none());
        assert!(map.get(&different).is_none());
        map.insert(signed, 2);
        assert_eq!(map.len(), 2);
    }
}

#[cfg(test)]
mod program_cache_invalidation_tests {
    use super::*;
    use std::collections::HashSet;

    fn shape(slot: usize) -> ProgramShape {
        (slot, 0, 0, 1, 1, (0, 0, 0, 0), false, true)
    }
    fn program(value: f32, words: usize) -> Arc<CachedProgram> {
        Arc::new(CachedProgram::new(
            crate::area_program::AreaProgram {
                rect: Rect::new(0, 0, 1, 1),
                data: vec![value; words],
            },
            None,
        ))
    }
    fn dirty(id: &str) -> HashSet<String> {
        [id.to_owned()].into_iter().collect()
    }

    #[test]
    fn previous_pose_programs_cannot_be_reused_as_current_crop_hits() {
        let mut cache = ProgramCache::default();
        let previous = program(1., 4);
        cache.insert("moving", shape(0), previous.clone());
        cache.insert("moving", shape(1), previous.clone());
        cache.mark_shift_sources(&dirty("moving"));
        assert!(!cache.contains("moving", &shape(0)));
        assert!(cache.get("moving", &shape(0)).is_none());
        assert!(Arc::ptr_eq(
            &cache.get_shift_source("moving", &shape(0)).unwrap(),
            &previous
        ));

        let current = program(2., 8);
        cache.insert("moving", shape(0), current.clone());
        cache.discard_shift_sources();
        assert!(!cache.contains("moving", &shape(1)));
        assert!(Arc::ptr_eq(
            &cache.get("moving", &shape(0)).unwrap(),
            &current
        ));
        assert_eq!(cache.bytes, ProgramCache::program_bytes("moving", &current));
    }

    #[test]
    fn replacement_accounts_only_one_live_program_and_fifo_record() {
        let mut cache = ProgramCache::default();
        cache.insert("moving", shape(0), program(1., 4));
        let replacement = program(2., 8);
        cache.insert("moving", shape(0), replacement.clone());
        assert_eq!(cache.bytes, 8 * 4 + "moving".len() * 2 + 512);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache.order.len(), 1);
        assert!(Arc::ptr_eq(
            &cache.get("moving", &shape(0)).unwrap(),
            &replacement
        ));
    }

    #[test]
    fn invalidation_preserves_other_nodes_and_live_program_readers() {
        let mut cache = ProgramCache::default();
        let reader = program(1., 4);
        let fixed = program(3., 12);
        cache.insert("moving", shape(0), reader.clone());
        cache.insert("moving", shape(1), program(2., 8));
        cache.insert("fixed", shape(0), fixed.clone());
        cache.retain_nodes(&dirty("moving"));
        assert!(!cache.entries.contains_key("moving"));
        assert!(cache.get("moving", &shape(0)).is_none());
        assert!(cache.get("moving", &shape(1)).is_none());
        assert_eq!(reader.data, vec![1.; 4]);
        assert!(Arc::ptr_eq(&cache.get("fixed", &shape(0)).unwrap(), &fixed));
        assert_eq!(cache.bytes, 12 * 4 + "fixed".len() * 2 + 512);
        assert_eq!(cache.order.len(), 1);
        cache.retain_nodes(&dirty("missing"));
        assert_eq!(cache.len(), 1);
        cache.retain_nodes(&dirty("fixed"));
        assert_eq!((cache.len(), cache.bytes, cache.order.len()), (0, 0, 0));
        assert!(cache.entries.is_empty());
    }

    #[test]
    fn repeated_invalidation_and_reinsertion_keeps_fifo_storage_bounded() {
        let mut cache = ProgramCache::default();
        cache.insert("fixed", shape(0), program(3., 12));
        for i in 0..5000 {
            cache.insert("moving", shape(0), program(i as f32, 4));
            cache.retain_nodes(&dirty("moving"));
            assert_eq!(cache.order.len(), 1, "iteration {i}");
            assert_eq!(cache.len(), 1);
        }
        assert_eq!(cache.bytes, 12 * 4 + "fixed".len() * 2 + 512);
    }

    #[test]
    fn reinsertion_is_evicted_in_its_new_fifo_position() {
        let mut cache = ProgramCache::default();
        let words = ProgramCache::LIMIT / 12;
        cache.insert("a", shape(0), program(1., words));
        cache.insert("b", shape(0), program(2., words));
        cache.retain_nodes(&dirty("a"));
        let newer = program(3., words);
        cache.insert("a", shape(0), newer.clone());
        cache.insert("c", shape(0), program(4., words));
        assert!(cache.get("b", &shape(0)).is_none());
        assert!(Arc::ptr_eq(&cache.get("a", &shape(0)).unwrap(), &newer));
        assert!(cache.get("c", &shape(0)).is_some());
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.order.len(), 2);
        assert_eq!(cache.entries.len(), 2);
        assert_eq!(cache.bytes, 2 * (words * 4 + 2 + 512));
        assert!(cache.bytes <= ProgramCache::LIMIT);
    }

    #[test]
    fn oversized_program_does_not_disturb_resident_entries() {
        let mut cache = ProgramCache::default();
        let fixed = program(1., 4);
        cache.insert("fixed", shape(0), fixed.clone());
        let before = cache.bytes;
        cache.insert("large", shape(0), program(2., ProgramCache::LIMIT / 4));
        assert_eq!(cache.bytes, before);
        assert_eq!(cache.order.len(), 1);
        assert!(Arc::ptr_eq(&cache.get("fixed", &shape(0)).unwrap(), &fixed));
        assert!(cache.get("large", &shape(0)).is_none());
    }

    #[test]
    fn fifo_serial_rollover_preserves_entries_order_and_accounting() {
        let mut cache = ProgramCache::default();
        let words = ProgramCache::LIMIT / 12;
        cache.next_order = u64::MAX - 1;
        let first = program(1., words);
        cache.insert("first", shape(0), first.clone());
        assert_eq!(cache.next_order, u64::MAX);
        let second = program(2., words);
        cache.insert("second", shape(0), second.clone());
        assert_eq!(cache.next_order, 2);
        assert_eq!(cache.order.keys().copied().collect::<Vec<_>>(), vec![0, 1]);
        assert!(Arc::ptr_eq(&cache.get("first", &shape(0)).unwrap(), &first));
        assert!(Arc::ptr_eq(
            &cache.get("second", &shape(0)).unwrap(),
            &second
        ));
        cache.insert("third", shape(0), program(3., words));
        assert!(cache.get("first", &shape(0)).is_none());
        assert!(cache.get("second", &shape(0)).is_some());
        assert!(cache.get("third", &shape(0)).is_some());
        assert_eq!(cache.order.len(), 2);
        assert_eq!(cache.len(), 2);
        assert_eq!(
            cache.bytes,
            2 * words * 4 + ("second".len() + "third".len()) * 2 + 1024
        );
        cache.retain_nodes(&dirty("second"));
        assert_eq!(cache.order.len(), 1);
        assert_eq!(cache.bytes, words * 4 + "third".len() * 2 + 512);
    }

    #[test]
    #[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
    fn benchmark_single_node_cache_invalidation() {
        use std::{hint::black_box, time::Instant};
        for count in [3000, 10000] {
            let mut cache = ProgramCache::default();
            let shared = program(1., 8);
            for i in 0..count {
                cache.insert(&format!("node-{i:05}"), shape(0), shared.clone());
            }
            let dirty = dirty("node-00000");
            let mut samples = Vec::new();
            for sample in 0..36 {
                let start = Instant::now();
                for _ in 0..32 {
                    cache.retain_nodes(black_box(&dirty));
                    cache.insert("node-00000", shape(0), shared.clone());
                }
                if sample >= 5 {
                    samples.push(start.elapsed().as_secs_f64() * 1000. / 32.);
                }
            }
            samples.sort_by(f64::total_cmp);
            println!(
                "{}",
                serde_json::json!({"nodes":count,"p50Ms":samples[15],"p95Ms":samples[29],"samplesMs":samples})
            );
            assert_eq!(cache.len(), count);
            assert_eq!(cache.order.len(), count);
        }
    }
}

#[cfg(test)]
mod resolved_camera_regressions {
    use super::*;
    use serde_json::json;
    #[test]
    fn resize_preserves_unaffected_programs_and_matches_fresh_compile() {
        let value = json!({"schemaVersion":16,"id":"d","name":"retention","pages":[{"id":"p","name":"p","background":"#ffffff","children":["a","b"]}],"nodes":{
   "a":{"id":"a","kind":"ellipse","width":40,"height":40,"fills":[{"kind":"solid","color":"#ff0000"}]},
   "b":{"id":"b","kind":"ellipse","width":40,"height":40,"transform":[1,0,0,1,500,0],"fills":[{"kind":"solid","color":"#00ff00"}]}}});
        let mut engine = Engine::new();
        engine.load_document(&value.to_string()).unwrap();
        let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":128,"height":128,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figmaSubpixel"})).unwrap();
        let first = engine
            .compile_gpu_region(&options, Rect::new(0, 0, 128, 128), None)
            .unwrap()
            .into_packet()
            .unwrap();
        let old = engine.camera_prepare.as_ref().unwrap().prepared["a"]
            .fill
            .clone();
        let mut after: crate::scene::Document = serde_json::from_value(value).unwrap();
        after.nodes.get_mut("b").unwrap().width = 50.;
        let patch = crate::editing::DocumentPatch {
            nodes: std::collections::BTreeMap::from([("b".into(), Some(after.nodes["b"].clone()))]),
            fields: Default::default(),
        };
        engine.apply_document_patch_with_damage(&patch).unwrap();
        let second = engine
            .compile_gpu_region(&options, Rect::new(0, 0, 128, 128), None)
            .unwrap()
            .into_packet()
            .unwrap();
        assert_eq!(first, second);
        assert!(Arc::ptr_eq(
            &old,
            &engine.camera_prepare.as_ref().unwrap().prepared["a"].fill
        ));
        assert!(engine.gpu_compile_cache_stats()["hits"].as_u64().unwrap() > 0);
        let mut reference = Engine::new();
        reference
            .load_document(&serde_json::to_string(&after).unwrap())
            .unwrap();
        assert_eq!(
            second,
            reference
                .compile_gpu_region(&options, Rect::new(0, 0, 128, 128), None)
                .unwrap()
                .into_packet()
                .unwrap()
        );
        // Visible geometry still invalidates and updates its sampled pixels/program.
        after.nodes.get_mut("a").unwrap().width = 70.;
        let patch = crate::editing::DocumentPatch {
            nodes: std::collections::BTreeMap::from([("a".into(), Some(after.nodes["a"].clone()))]),
            fields: Default::default(),
        };
        engine.apply_document_patch_with_damage(&patch).unwrap();
        let changed = engine
            .compile_gpu_region(&options, Rect::new(0, 0, 128, 128), None)
            .unwrap()
            .into_packet()
            .unwrap();
        reference
            .load_document(&serde_json::to_string(&after).unwrap())
            .unwrap();
        assert_ne!(changed, second);
        assert_eq!(
            changed,
            reference
                .compile_gpu_region(&options, Rect::new(0, 0, 128, 128), None)
                .unwrap()
                .into_packet()
                .unwrap()
        );
    }
}

#[cfg(test)]
mod integrated_leaf_culling_tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> (Node, crate::geometry_snapshot::Prepared) {
        let node: Node = serde_json::from_value(
            json!({"id":"shadow","kind":"rectangle","width":120,"height":68,
            "fills":[{"kind":"solid","color":"#fff"}],
            "effects":[{"kind":"shadow","radius":35,"x":10,"y":15,"spread":0,"color":"#fff"}]}),
        )
        .unwrap();
        let fill = Rect::new(-2985, -10325, 7691, 4330);
        let prepared = crate::geometry_snapshot::Prepared {
            support_culled: false,
            subtree_cullable: false,
            leaf_guard_bounds: None,
            fill_bounds: None,
            matrix: Transform([64., 0., 0., 64., 0., 0.]),
            fill: Arc::new(Vec::new()),
            fill_program_bounds: fill,
            strokes: Vec::new(),
            open_strokes: Vec::new(),
            stroke_program_bounds: Vec::new(),
            bounds: fill.expand(6080),
            halo: 6080,
            segments: 0,
        };
        (node, prepared)
    }
    #[test]
    fn opaque_backdrop_across_a_device_pixel_edge_keeps_partial_and_exposed_samples() {
        let (mut n, mut p) = fixture();
        n.effects[0].kind = "background-blur".into();
        n.fills[0].color = "#051227".into();
        let trapezoid = |bottom| crate::path::Contour {
            closed: true,
            points: vec![
                Point::new(-120., -80.),
                Point::new(120., -80.),
                Point::new(100.25, bottom),
                Point::new(-100.25, bottom),
            ],
        };
        let tile = Rect::new(-16, 20, 32, 16);
        p.fill = Arc::new(vec![trapezoid(32.)]);
        assert_eq!(constant_fill_coverage(&n, &p, tile), None);
        assert!(irrelevant_backdrop(&n, &p, tile, false, true));
        assert!(!irrelevant_backdrop(&n, &p, tile, false, false));
        assert!(!irrelevant_backdrop(
            &n,
            &p,
            Rect::new(98, 20, 16, 16),
            false,
            true
        ));
        n.fills[0].opacity = 0.5;
        assert!(!irrelevant_backdrop(&n, &p, tile, false, true));
        n.fills[0].opacity = 1.;
        p.fill = Arc::new(vec![trapezoid(32.25)]);
        assert!(!irrelevant_backdrop(&n, &p, tile, false, true));
    }
    #[test]
    fn high_zoom_tile_straddling_an_opaque_backdrop_keeps_the_exposed_background() {
        let document = json!({"schemaVersion":18,"id":"d","name":"backdrop edge",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["picture","band"]}],"nodes":{
            "picture":{"id":"picture","kind":"rectangle","width":800,"height":400,"blend":"normal",
                "fills":[{"kind":"linear","color":"#3688ff","stops":[{"offset":0,"color":"#ffffff"},{"offset":1,"color":"#3688ff"}]}]},
            "band":{"id":"band","kind":"rectangle","width":600,"height":128,"blend":"normal",
                "fills":[{"kind":"solid","color":"#051227"}],
                "effects":[{"kind":"background-blur","radius":18.4,"color":"#000000"}]}}});
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let region = Rect::new(6380, 8000, 514, 514);
        let options = json!({"pageId":"p","width":514,"height":514,"view":{"x":0,"y":0,"zoom":64},
            "rasterProfile":"analytic","gpuViewport":region,"gpuAnalyticRegions":true});
        let scene = engine.compile_gpu_request(&options.to_string()).unwrap();
        assert_eq!(scene.output, Some(region));
        assert!(scene.nodes["band"].effects.is_empty());
        assert!(!scene.nodes["picture"].fills.is_empty());
        assert_eq!(engine.doc.as_ref().unwrap().nodes["band"].effects.len(), 1);
    }
    #[test]
    fn topology_3200_offscreen_shadow_does_not_reach_the_tile() {
        let (n, p) = fixture();
        let tile = Rect::new(0, -300, 514, 514);
        assert!(!p.bounds.intersect(tile).empty());
        let exact = integrated_leaf_output_bounds(&n, &p).unwrap();
        assert!(exact.intersect(tile).empty());
        // A crop which actually receives the shadow must remain demanded.
        assert!(!exact.intersect(Rect::new(0, -4000, 514, 514)).empty());
    }
    #[test]
    fn unsupported_effects_and_geometry_keep_the_conservative_path() {
        let (n, p) = fixture();
        for kind in ["inner-shadow", "background-blur", "glass", "texture"] {
            let mut other = n.clone();
            other.effects[0].kind = kind.into();
            assert!(integrated_leaf_output_bounds(&other, &p).is_none());
        }
        let mut other = n.clone();
        other.effects.push(n.effects[0].clone());
        assert!(integrated_leaf_output_bounds(&other, &p).is_none());
        let mut other = n.clone();
        other.effects[0].spread = 1.;
        assert!(integrated_leaf_output_bounds(&other, &p).is_none());
        let mut other = n.clone();
        other.children.push("child".into());
        assert!(integrated_leaf_output_bounds(&other, &p).is_none());
        let mut other = n.clone();
        other.fills[0].kind = "linear".into();
        assert!(integrated_leaf_output_bounds(&other, &p).is_none());
        let mut far = p.clone();
        far.fill_program_bounds = Rect::new(1_048_576, 0, 10, 10);
        assert!(integrated_leaf_output_bounds(&n, &far).is_none());
    }
    #[test]
    fn fractional_radius_and_rotated_offsets_keep_all_tent_and_bilinear_taps() {
        let (mut n, mut p) = fixture();
        p.matrix = Transform([0., 2., -3., 0., 0., 0.]);
        p.fill_program_bounds = Rect::new(-100, -100, 200, 200);
        n.effects[0].radius = 3.1;
        let support = integrated_leaf_output_bounds(&n, &p).unwrap();
        for x in [-100, 99] {
            for y in [-100, 99] {
                for dx in -11..=11 {
                    for dy in -11..=11 {
                        assert!(support.index(x + dx - 45, y + dy + 20).is_some());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod page_predicate_cache_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn backdrop_samples_follow_ancestor_opacity_and_the_selected_effect() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion":20,"id":"d","name":"sampling",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["group"]}],
            "nodes":{
                "group":{"id":"group","kind":"group","width":80,"height":60,"children":["lens"]},
                "lens":{"id":"lens","kind":"rectangle","width":16,"height":20,
                        "effects":[{"kind":"background-blur","radius":2,"color":"#000000"}]}
            }
        }))
        .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId":"p","width":32,"height":32,"rasterProfile":"figmaSubpixel",
            "view":{"x":0.25,"y":0.125,"zoom":1.5}
        }))
        .unwrap();
        let mut engine = Engine::new();
        let verify = |engine: &mut Engine, expected: bool| {
            for x in [0, 1024] {
                let scene = engine
                    .compile_gpu_region(&options, Rect::new(x, 0, 32, 32), None)
                    .unwrap();
                assert_eq!(scene.backdrop_samples, expected);
                assert_eq!(
                    scene.backdrop_samples,
                    crate::fidelity::has_backdrop(engine.doc.as_ref().unwrap(), &options)
                );
            }
        };
        // Complete same-document installs may retain a previous camera.
        for opacity in [1., 0., 0.125] {
            doc.nodes.get_mut("group").unwrap().opacity = opacity;
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            verify(&mut engine, opacity > 0.);
        }
        // A material patch followed by an identical reinstall before any
        // redraw must not revive the pre-patch page predicates.
        let before = doc.clone();
        doc.nodes.get_mut("group").unwrap().opacity = 0.;
        engine
            .apply_document_patch(&crate::editing::DocumentPatch::between(&before, &doc).unwrap())
            .unwrap();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        verify(&mut engine, false);

        doc.nodes.get_mut("group").unwrap().opacity = 1.;
        let lens = doc.nodes.get_mut("lens").unwrap();
        let mut identity = lens.effects[0].clone();
        identity.radius = 0.;
        lens.effects.insert(0, identity);
        for visible in [true, false] {
            doc.nodes.get_mut("lens").unwrap().effects[0].visible = visible;
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            verify(&mut engine, !visible);
        }
    }

    #[test]
    fn cached_presence_tracks_page_effect_visibility_and_document_mutation() {
        let mut d:Document=serde_json::from_value(json!({"schemaVersion":20,"id":"cache","name":"cache",
            "colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]},{"id":"q","name":"q","background":"#ffffff","children":["b"]}],
            "nodes":{"a":{"id":"a","kind":"rectangle","width":128,"height":128,"fills":[{"kind":"solid","color":"#123456"}]},
                "b":{"id":"b","kind":"rectangle","width":128,"height":128,"fills":[{"kind":"solid","color":"#fedcba"}]}}
        })).unwrap();
        let mut actual = Engine::new();
        actual
            .load_document(&serde_json::to_string(&d).unwrap())
            .unwrap();
        for mode in 0..5 {
            d.nodes.get_mut("a").unwrap().effects=match mode {
                1|2=>serde_json::from_value(json!([{"kind":"zoom-blur","color":"#000000","visible":mode==1,"zoomBlur":{"amount":10,"center":[4,4]}}])).unwrap(),
                3=>serde_json::from_value(json!([{"kind":"gaussian-blur","color":"#000000","radius":3.75}])).unwrap(),
                _=>vec![],
            };
            d.nodes.get_mut("b").unwrap().effects = if mode == 4 {
                serde_json::from_value(
                    json!([{"kind":"background-blur","color":"#000000","radius":2.25}]),
                )
                .unwrap()
            } else {
                vec![]
            };
            actual
                .apply_document_patch(
                    &serde_json::from_value(
                        json!({"nodes":{"a":d.nodes["a"],"b":d.nodes["b"]},"fields":{}}),
                    )
                    .unwrap(),
                )
                .unwrap();
            for page in ["p", "q", "p"] {
                for scale in [1., 1.25] {
                    let options=json!({"pageId":page,"width":64,"height":64,"view":{"x":0.25,"y":-0.375,"zoom":scale},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":16,"h":16}}).to_string();
                    let a = actual.compile_gpu_request(&options).unwrap();
                    let properties = actual.world_support.as_ref().unwrap().properties;
                    assert_eq!(properties.has_zoom, page == "p" && mode == 1);
                    assert_eq!(properties.backdrops.single_chain, page == "q" && mode == 4);
                    assert_eq!(a.backdrop_samples, page == "q" && mode == 4);
                    let mut fresh = Engine::new();
                    fresh
                        .load_document(&serde_json::to_string(&d).unwrap())
                        .unwrap();
                    let b = fresh.compile_gpu_request(&options).unwrap();
                    // Canonical JSON retains numeric spelling/sign rather than
                    // Value's numeric equality; program arrays remain included.
                    assert_eq!(
                        serde_json::to_string(&serde_json::to_value(a).unwrap()).unwrap(),
                        serde_json::to_string(&serde_json::to_value(b).unwrap()).unwrap(),
                        "mode {mode}, page {page}, scale {scale}"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod streamed_gaussian_tests {
    use super::*;
    use serde_json::json;
    fn document() -> Document {
        serde_json::from_value(json!({"schemaVersion":20,"id":"large-blur","name":"large-blur","colorManagement":{"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
            "pages":[{"id":"p","name":"p","children":["ellipse"],"background":"#ffffff"}],"nodes":{"ellipse":{"id":"ellipse","kind":"ellipse","width":477.1432495117188,"height":264.1494750976562,
            "fills":[{"kind":"solid","color":"#59aeff"}],"effects":[{"kind":"gaussian-blur","radius":10.77823925018311,"color":"#000000"}]}}})).unwrap()
    }
    #[test]
    fn wide_gaussian_streams_source_under_original_intermediate_budget() {
        let d = document();
        let mut e = Engine::new();
        e.load_document(&serde_json::to_string(&d).unwrap())
            .unwrap();
        let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514}});
        assert!(e.compile_gpu_request(&r.to_string()).is_err());
        r["gpuGaussianRegions"] = json!(true);
        let scene = e.compile_gpu_request(&r.to_string()).unwrap();
        let plan = scene.nodes["ellipse"].gaussian_region.as_ref().unwrap();
        assert!(scene.extent.pixels() < 1_000_000);
        assert!(plan.source.pixels() > 16_777_216);
        assert!(
            u64::from(plan.source.w - 2 * plan.radii[0]) * u64::from(plan.source.h) <= 16_777_216
        );
        assert_eq!(
            plan.radii,
            crate::effects::gaussian_box_radii_region(10.77823925018311 * 64.).unwrap()
        );
        assert!(crate::effects::gaussian_box_radii(10.77823925018311 * 64.).is_err());
        assert!(crate::rational_filter::RationalKernel::uniform_box(plan.radii[0]).is_err());
        assert!(crate::rational_filter::RationalKernel::regional_box(plan.radii[0]).is_ok());
        r["view"]["y"] = json!(-8000.);
        let interior = e.compile_gpu_request(&r.to_string()).unwrap();
        assert!(interior.nodes["ellipse"].gaussian_region.is_none());
        assert!(interior.nodes["ellipse"].effects.is_empty());
        assert!(interior.nodes["ellipse"].rect.pixels() < 1_000_000);
        assert_eq!(
            e.doc.as_ref().unwrap().nodes["ellipse"].effects.len(),
            1,
            "authored effect stays intact"
        );
    }
    #[test]
    fn reduced_gaussian_keeps_native_output_and_only_admits_broad_convex_sdr_sources() {
        let d = document();
        let original = serde_json::to_string(&d).unwrap();
        let mut e = Engine::new();
        e.load_document(&original).unwrap();
        let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true});
        // Factor 2 would exceed this recipe's unchanged 4M source-pixel cap.
        r["gpuGaussianReduction"] = json!(2);
        assert_eq!(
            e.compile_gpu_request(&r.to_string()).unwrap().nodes["ellipse"]
                .gaussian_region
                .as_ref()
                .unwrap()
                .factor,
            None
        );
        for factor in [4, 8] {
            r["gpuGaussianReduction"] = json!(factor);
            let scene = e.compile_gpu_request(&r.to_string()).unwrap();
            let node = &scene.nodes["ellipse"];
            let plan = node.gaussian_region.as_ref().unwrap();
            assert_eq!(plan.factor, Some(factor));
            assert_eq!(plan.full_output, Some(Rect::new(0, 0, 514, 514)));
            assert!(plan.source.pixels() <= 4_194_304);
            assert!(!node.fill.rect.empty());
            assert_eq!(node.fill.rect.intersect(plan.source), node.fill.rect);
            assert_eq!(node.effects[0].radius, d.nodes["ellipse"].effects[0].radius);
            assert_eq!(
                serde_json::to_string(e.doc.as_ref().unwrap()).unwrap(),
                original
            );
        }
        for invalid in [json!(1), json!(3), json!(-1), json!(true)] {
            r["gpuGaussianReduction"] = invalid;
            assert!(e.compile_gpu_request(&r.to_string()).is_err());
        }
        let mut hdr = d.clone();
        hdr.nodes.get_mut("ellipse").unwrap().fills[0].color = "color(srgb-linear 2 0 0)".into();
        e.load_document(&serde_json::to_string(&hdr).unwrap())
            .unwrap();
        r["gpuGaussianReduction"] = json!(4);
        assert_eq!(
            e.compile_gpu_request(&r.to_string()).unwrap().nodes["ellipse"]
                .gaussian_region
                .as_ref()
                .unwrap()
                .factor,
            None
        );
        let n = &d.nodes["ellipse"];
        let matrix = Transform([64., 0., 0., 64., 0., 0.]);
        let plan = gaussian_region_plan(n, matrix, Rect::new(0, 0, 32, 32)).unwrap();
        let mut thin = n.clone();
        thin.width = 1.;
        let paths = thin.paths().unwrap();
        assert!(reduced_gaussian_source(&thin, matrix, &plan, &paths.0, 4).is_none());
    }
    #[test]
    fn wide_image_gaussian_preserves_source_support_and_never_uses_a_reduced_image_grid() {
        use base64::Engine as _;
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, 2, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&[
                    255, 0, 0, 255, 0, 255, 0, 127, 0, 0, 255, 63, 255, 255, 255, 0,
                ])
                .unwrap();
        }
        let uri = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        );
        let mut d = document();
        let n = d.nodes.get_mut("ellipse").unwrap();
        n.fills[0].kind = "image".into();
        n.fills[0].image = Some(uri.into());
        n.transform = Transform([-1., 0., 0., 1., 477.1432495117188, 0.]);
        let original = serde_json::to_string(&d).unwrap();
        let mut e = Engine::new();
        e.load_document(&original).unwrap();
        let mut r = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-2000.,"zoom":64.},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514}});
        assert!(e.compile_gpu_request(&r.to_string()).is_err());
        r["gpuGaussianRegions"] = json!(true);
        r["gpuGaussianReduction"] = json!(8);
        let scene = e.compile_gpu_request(&r.to_string()).unwrap();
        let node = &scene.nodes["ellipse"];
        let plan = node.gaussian_region.as_ref().unwrap();
        assert_eq!(plan.factor, None);
        assert_eq!(node.fills[0].kind, "image");
        assert_eq!(
            plan.radii,
            crate::effects::gaussian_box_radii_region(d.nodes["ellipse"].effects[0].radius * 64.)
                .unwrap()
        );
        assert!(scene.extent.pixels() < 1_000_000);
        assert!(plan.source.pixels() > 16_777_216);
        r["view"]["y"] = json!(-8000.);
        let interior = e.compile_gpu_request(&r.to_string()).unwrap();
        assert!(
            interior.nodes["ellipse"].gaussian_region.is_some(),
            "constant geometry cannot prove constant image colour"
        );
        assert_eq!(interior.nodes["ellipse"].effects[0].kind, "gaussian-blur");
        assert_eq!(
            serde_json::to_string(e.authored_document().unwrap()).unwrap(),
            original
        );
    }
    #[test]
    fn dependent_and_oversized_streams_do_not_inherit_new_admission() {
        let d = document();
        let n = &d.nodes["ellipse"];
        let m = Transform([64., 0., 0., 64., 0., 0.]);
        let output = Rect::new(0, 0, 514, 514);
        assert!(gaussian_region_plan(n, m, output).is_some());
        let mut masked = n.clone();
        masked.mask = true;
        assert!(gaussian_region_plan(&masked, m, output).is_none());
        let mut clipped = n.clone();
        clipped.clip = true;
        assert!(gaussian_region_plan(&clipped, m, output).is_none());
        assert!(gaussian_region_plan(n, Transform([128., 0., 0., 128., 0., 0.]), output).is_none());
        assert!(gaussian_region_plan(n, m, Rect::new(0, 0, 1024, 1024)).is_none());
        assert!(gaussian_region_plan(n, m, Rect::new(1_048_000, 0, 514, 514)).is_none());
    }
    #[test]
    fn imported_closed_ellipse_network_uses_reduced_gaussian() {
        let n: Node = serde_json::from_str(include_str!(
            "../../../../testing/fixtures/design/topology-gaussian-leaf.json"
        ))
        .unwrap();
        let matrix = Transform([64., 0., 0., 64., 729000., 425000.]);
        let plan = gaussian_region_plan(&n, matrix, Rect::new(729087, 425471, 514, 514)).unwrap();
        let path = n.paths().unwrap().0;
        assert!(reduced_gaussian_source(&n, matrix, &plan, &path, 4).is_some());
    }
    #[test]
    fn medium_gaussian_reduction_declines_thin_sources_without_changing_the_original_plan() {
        let mut d = document();
        d.nodes.get_mut("ellipse").unwrap().effects[0].radius = 4.619245529174805;
        let mut e = Engine::new();
        e.load_document(&serde_json::to_string(&d).unwrap())
            .unwrap();
        let mut options = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true});
        assert!(
            e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
                .gaussian_region
                .is_none()
        );
        options["gpuGaussianReduction"] = json!(4);
        assert_eq!(
            e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
                .gaussian_region
                .as_ref()
                .unwrap()
                .factor,
            Some(4)
        );
        d.nodes.get_mut("ellipse").unwrap().width = 0.5;
        e.load_document(&serde_json::to_string(&d).unwrap())
            .unwrap();
        options["view"]["x"] = json!(0.);
        assert!(
            e.compile_gpu_request(&options.to_string()).unwrap().nodes["ellipse"]
                .gaussian_region
                .is_none()
        );
    }
    #[test]
    fn source_filter_crop_keeps_the_shadow_and_native_sharp_geometry_separate() {
        let mut d = document();
        let n = d.nodes.get_mut("ellipse").unwrap();
        n.effects[0].kind = "inner-shadow".into();
        n.effects[0].radius = 60.;
        n.fills[0].opacity = 0.9;
        let mut engine = Engine::new();
        let authored = serde_json::to_string(&d).unwrap();
        engine.load_document(&authored).unwrap();
        let mut request = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
        let plan = engine.compile_gpu_request(&request.to_string()).unwrap();
        let node = &plan.nodes["ellipse"];
        let field = node.source_filter_field.as_ref().unwrap();
        assert!(field.factor > 1 && field.input.pixels() <= 524288 && !field.masks.is_empty());
        assert!(node.rect.w < 1024 && node.rect.h < 1024);
        assert_eq!(node.effects[0].radius, 60.);
        assert_eq!(
            serde_json::to_string(engine.doc.as_ref().unwrap()).unwrap(),
            authored
        );
        request["gpuSourceFilterFields"] = json!(false);
        if let Ok(reference) = engine.compile_gpu_request(&request.to_string()) {
            assert!(
                reference
                    .nodes
                    .values()
                    .all(|n| n.source_filter_field.is_none())
            );
        }
    }
    #[test]
    fn overlapping_soft_children_keep_their_separate_gaussians_in_painter_order() {
        let mut doc = document();
        let mut group = doc.nodes["ellipse"].clone();
        group.id = "group".into();
        group.kind = "group".into();
        group.fills.clear();
        group.children = vec!["ellipse".into(), "second".into()];
        group.effects[0].radius = 8.24;
        let mut second = doc.nodes["ellipse"].clone();
        second.id = "second".into();
        second.fills[0].color = "color(srgb 1 0 0.125 / 0.53)".into();
        second.effects[0].radius = 6.;
        doc.pages[0].children = vec![group.id.clone()];
        doc.nodes.insert(group.id.clone(), group);
        doc.nodes.insert(second.id.clone(), second);
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let options = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
        let scene = engine.compile_gpu_request(&options.to_string()).unwrap();
        let field = scene.nodes["group"].source_filter_field.as_ref().unwrap();
        assert!(field.gaussian && field.input.pixels() <= 524288);
        assert_eq!(field.group_roots, ["ellipse", "second"]);
        assert!(scene.nodes["group"].children.is_empty());
        assert!(scene.nodes["second"].matrix.max_scale() < 64.);
        assert_eq!(scene.nodes["second"].effects[0].radius, 6.);
        assert_eq!(
            scene.nodes["second"].fills[0].color,
            "color(srgb 1 0 0.125 / 0.53)"
        );
        assert!(scene.colors.contains_key("color(srgb 1 0 0.125 / 0.53)"));
        assert_eq!(scene.nodes["second"].fill.sample_count, Some(4));
    }
    #[test]
    fn a_group_shadow_samples_the_small_silhouette_and_draws_its_native_child() {
        let mut doc = document();
        let mut group = doc.nodes["ellipse"].clone();
        group.id = "shadow-group".into();
        group.kind = "group".into();
        group.fills.clear();
        group.children = vec!["ellipse".into()];
        group.effects[0].kind = "shadow".into();
        group.effects[0].radius = 5.;
        group.effects[0].x = 4.;
        let child = doc.nodes.get_mut("ellipse").unwrap();
        child.effects.clear();
        child.fills[0].opacity = 0.6;
        doc.pages[0].children = vec![group.id.clone()];
        doc.nodes.insert(group.id.clone(), group);
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let req = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},
            "gpuGaussianRegions":true,"gpuSourceFilterFields":true});
        let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
        let parent = &scene.nodes["shadow-group"];
        let field = parent.source_filter_field.as_ref().unwrap();
        assert!(!field.gaussian && field.factor > 1 && field.sharp_halo == 0);
        assert_eq!(parent.children, ["ellipse"]);
        assert_eq!(scene.nodes["ellipse"].matrix.max_scale(), 64.);
        assert_eq!(field.group_roots.len(), 1);
        assert_eq!(
            scene.nodes[&field.group_roots[0]].matrix.max_scale(),
            64. / f64::from(field.factor)
        );
        assert_eq!(engine.doc.as_ref().unwrap().nodes.len(), 2);
    }
    #[test]
    fn pointwise_colour_controls_do_not_widen_a_siblings_source_shadow() {
        let mut doc = document();
        let mut adjusted = doc.nodes["ellipse"].clone();
        adjusted.id = "adjusted".into();
        adjusted.effects[0].kind = "color-controls".into();
        adjusted.effects[0].radius = 0.;
        adjusted.effects[0].color_controls = Some(crate::color_controls::ColorControls {
            brightness: 0.1,
            ..Default::default()
        });
        doc.pages[0].children.push(adjusted.id.clone());
        doc.nodes.insert(adjusted.id.clone(), adjusted);
        let node = doc.nodes.get_mut("ellipse").unwrap();
        node.effects[0].kind = "shadow".into();
        node.effects[0].radius = 60.;
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let req = json!({"pageId":"p","width":514,"height":514,"view":{"x":-15000.,"y":-200.,"zoom":64.},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":514,"h":514},
            "gpuGaussianRegions":true,"gpuSourceFilterFields":true});
        let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
        assert!(scene.extent.pixels() < 1_000_000);
        assert!(scene.nodes["ellipse"].source_filter_field.is_some());
        assert_eq!(scene.nodes["adjusted"].effects[0].kind, "color-controls");
    }
    #[test]
    fn source_filter_stacks_preserve_order_and_reject_dependent_translucent_masks() {
        let mut doc = document();
        let node = doc.nodes.get_mut("ellipse").unwrap();
        let mut shadow = node.effects[0].clone();
        shadow.kind = "inner-shadow".into();
        shadow.radius = 8.;
        node.effects = vec![shadow.clone(), shadow.clone()];
        node.effects[0].spread = 2.;
        node.effects[1].radius = 15.;
        let request = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":-15000.,"y":-200.,"zoom":64.},"rasterProfile":"figmaSubpixel",
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514},"gpuGaussianRegions":true,"gpuSourceFilterFields":true});
        let compile = |doc: &Document| {
            let mut engine = Engine::new();
            engine
                .load_document(&serde_json::to_string(doc).unwrap())
                .unwrap();
            engine.compile_gpu_request(&request.to_string())
        };
        let scene = compile(&doc).unwrap();
        let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
        assert_eq!(
            (field.effect_index, field.additional[0].effect_index),
            (0, 1)
        );
        assert_eq!(field.additional.len(), 1);
        doc.nodes.get_mut("ellipse").unwrap().fills[0].opacity = 0.5;
        let node = &doc.nodes["ellipse"];
        assert!(!source_filter::eligible(
            node,
            Transform([64., 0., 0., 64., 0., 0.]),
            Rect::new(0, 0, 514, 514)
        ));

        let node = doc.nodes.get_mut("ellipse").unwrap();
        node.effects[0].spread = 0.;
        node.effects[0].radius = 0.;
        node.effects[0].x = 3.;
        node.effects[1].kind = "shadow".into();
        let scene = compile(&doc).unwrap();
        let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
        assert_eq!(field.effect_index, 1);
        assert!(field.additional.is_empty() && field.sharp_halo >= 192);

        doc.nodes.get_mut("ellipse").unwrap().effects[1].kind = "gaussian-blur".into();
        let scene = compile(&doc).unwrap();
        let field = scene.nodes["ellipse"].source_filter_field.as_ref().unwrap();
        assert!(field.gaussian && field.effect_index == 1 && field.sharp_halo == 0);
    }
    #[test]
    fn diagonal_contours_certify_only_the_side_with_constant_winding() {
        let poly = crate::path::Contour {
            closed: true,
            points: vec![
                Point::new(0., 0.),
                Point::new(2000., 2000.),
                Point::new(2000., 0.),
            ],
        };
        assert_eq!(
            constant_contours(
                std::slice::from_ref(&poly),
                false,
                Rect::new(1200, 100, 16, 16)
            ),
            Some(true)
        );
        assert_eq!(
            constant_contours(
                std::slice::from_ref(&poly),
                false,
                Rect::new(100, 1200, 16, 16)
            ),
            Some(false)
        );
        assert_eq!(
            constant_contours(&[poly], false, Rect::new(400, 399, 16, 16)),
            None
        );
    }
}

#[cfg(test)]
mod pose_area_warm_tests {
    use crate::{Engine, math::Transform};
    use serde_json::json;

    #[test]
    fn parallel_pose_programs_match_a_fresh_fractional_board_translation() {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for i in 0..60 {
            let id = format!("v{i:02}");
            children.push(id.clone());
            nodes.insert(id.clone(), json!({
                "id": id, "kind": "vector", "width": 24, "height": 18,
                "transform": [1, 0, 0, 1, (i % 10) as f64 * 28.0, (i / 10) as f64 * 26.0],
                "fills": [{"kind": "solid", "color": "#243044"}],
                "network": {
                    "vertices": [
                        {"id": "a", "x": 2, "y": 9}, {"id": "b", "x": 12, "y": 2},
                        {"id": "c", "x": 22, "y": 9}, {"id": "d", "x": 12, "y": 16}
                    ],
                    "edges": [
                        {"id": "ab", "from": "a", "to": "b", "c1": {"x": 2, "y": 4}, "c2": {"x": 6, "y": 2}},
                        {"id": "bc", "from": "b", "to": "c", "c1": {"x": 18, "y": 2}, "c2": {"x": 22, "y": 4}},
                        {"id": "cd", "from": "c", "to": "d", "c1": {"x": 22, "y": 14}, "c2": {"x": 18, "y": 16}},
                        {"id": "da", "from": "d", "to": "a", "c1": {"x": 6, "y": 16}, "c2": {"x": 2, "y": 14}}
                    ]
                }
            }));
        }
        nodes.insert(
            "board".into(),
            json!({
                "id": "board", "kind": "frame", "width": 320, "height": 180, "clip": true,
                "transform": [1, 0, 0, 1, 8, 6],
                "fills": [{"kind": "solid", "color": "color(srgb 0.86 0.91 0.94 / 1)"}],
                "children": children
            }),
        );
        let doc = json!({
            "schemaVersion": 20, "id": "warm", "name": "warm",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["board"]}],
            "nodes": nodes
        });
        let options = json!({
            "pageId": "p", "width": 400, "height": 240,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.6},
            "rasterProfile": "figmaSubpixel",
            "captureViewport": {"x": 0, "y": 0, "w": 400, "h": 240}
        })
        .to_string();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine
            .compile_gpu(&serde_json::from_str(&options).unwrap())
            .unwrap();
        let pose = std::collections::BTreeMap::from([(
            "board".into(),
            Transform([1.0, 0.0, 0.0, 1.0, 8.37, 6.0]),
        )]);
        assert!(engine.apply_interaction_transforms(&pose).unwrap());
        let packet = engine.compile_gpu_packet_request(&options).unwrap();
        let mut moved = doc;
        moved["nodes"]["board"]["transform"] = json!([1, 0, 0, 1, 8.37, 6]);
        let mut fresh = Engine::new();
        fresh.load_document(&moved.to_string()).unwrap();
        let reference = fresh.compile_gpu_packet_request(&options).unwrap();
        assert_eq!(
            packet, reference,
            "parallel pose programs must match a fresh fractional compile"
        );
        assert!(engine.gpu_compile_cache_stats()["builds"].as_u64().unwrap() > 48);
    }
}
