//! Iterative heap-stack implementation of `Compiler::node`,
//! `Compiler::node_with_outline`, and `Compiler::compile_node`.
//!
//! Previously `node_with_outline` and the 1,026-line `compile_node` recursed
//! mutually on the native call stack with large local structs (`Option<Node>`,
//! `GpuNode`, stroke/paint vectors), overflowing a 2 MiB worker thread stack
//! after ~5 levels of nesting (#6931). Driving traversal with an explicit heap
//! `Vec<Box<CompileFrame>>` and splitting enter/stroke/emit phases into
//! `#[inline(never)]` helpers keeps native call-stack usage O(1) while
//! preserving exact compilation order, fragment caching, and an explicit
//! fail-closed `depth > 64` nesting guard.

use super::{
    Compiler, GpuNode, GpuPaint, GpuStroke, analytic_regions, backdrop_output_bounds,
    constant_gaussian, device_box, gaussian_region_plan, gaussian_region_plan_above, halo,
    integrated_leaf_output_bounds, irrelevant_backdrop, opaque_interior, reduced_gaussian_source,
    source_filter::SourceFilter, source_filter_constant, source_occlusion,
};
use crate::{
    math::{Rect, Transform},
    scene::{Document, Node},
    stroke,
};
use std::{collections::HashMap, sync::Arc};

pub(super) const MAX_COMPILE_DEPTH: usize = 64;
const DEPTH_EXCEEDED_ERROR: &str = "GPU scene nesting exceeds 64";

enum PendingChildren<'a> {
    Empty,
    All {
        slice: &'a [String],
        start: usize,
        mask: Option<&'a str>,
        next: usize,
    },
    Indexed {
        slice: &'a [String],
        indices: Vec<usize>,
        start: usize,
        cursor: usize,
    },
}

impl<'a> PendingChildren<'a> {
    fn next_child(&mut self) -> Option<&'a str> {
        match self {
            Self::Empty => None,
            Self::All {
                slice,
                start,
                mask,
                next,
            } => {
                while *next < slice.len() {
                    let index = *next;
                    *next += 1;
                    let child = slice[index].as_str();
                    if index < *start && *mask != Some(child) {
                        continue;
                    }
                    return Some(child);
                }
                None
            }
            Self::Indexed {
                slice,
                indices,
                start,
                cursor,
            } => {
                while *cursor < indices.len() {
                    let index = indices[*cursor];
                    *cursor += 1;
                    if index < *start {
                        continue;
                    }
                    return Some(slice[index].as_str());
                }
                None
            }
        }
    }
}

struct CompileFrame<'a> {
    id: &'a str,
    depth: usize,
    geometric: bool,
    requested: Option<Rect>,
    fragment_begin: Option<usize>,
    outline: Option<Box<Node>>,
    matrix: Transform,
    scale: f64,
    extent: Rect,
    own: Rect,
    rect: Rect,
    source_region: Option<Rect>,
    omit_backdrop: bool,
    omit_filter: bool,
    has_inactive_gaussian: bool,
    source_filter_field: Option<Box<SourceFilter>>,
    analytic_region: Option<Box<analytic_regions::NodeRegion>>,
    wide_image_gaussian: Option<crate::wide_image_gaussian::Plan>,
    uniform_shadow: Option<Rect>,
    cached_paths: Option<crate::path::SharedPaths>,
    children: PendingChildren<'a>,
    active_child: Option<&'a str>,
}

impl<'a> CompileFrame<'a> {
    fn node<'b>(&'b self, doc: &'b Document) -> &'b Node {
        self.outline
            .as_deref()
            .unwrap_or_else(|| &doc.nodes[self.id])
    }
}

enum EnterOutcome<'a> {
    Done(Rect),
    Continue(Box<CompileFrame<'a>>),
}

struct PendingEntry<'a> {
    id: &'a str,
    parent: Transform,
    requested: Option<Rect>,
    inherited_outline: bool,
    use_fragments: bool,
    depth: usize,
}

#[inline(never)]
fn resolve_node_paths(
    doc: &Document,
    fonts: &crate::font::Fonts,
    id: &str,
    n: &Node,
    slot: &mut Option<crate::path::SharedPaths>,
    paths: &mut HashMap<String, crate::path::SharedPaths>,
) -> Result<crate::path::SharedPaths, String> {
    if let Some(hit) = slot.as_ref() {
        return Ok(Arc::clone(hit));
    }
    let is_group_backdrop =
        n.kind == "group" && n.boolean_operation.is_none() && n.backdrop_effect().is_some();
    let resolved = match paths.get(id).filter(|_| !is_group_backdrop) {
        Some(p) => Arc::clone(p),
        None => {
            let local = if n.kind == "text" {
                crate::path::LocalPaths::Text(fonts.node_path_shared(n)?)
            } else if is_group_backdrop {
                crate::curve_boolean::group_backdrop_silhouette(doc, fonts, n)?
            } else {
                n.local_paths()?
            };
            let shared = Arc::new(local);
            paths.insert(id.to_owned(), Arc::clone(&shared));
            shared
        }
    };
    *slot = Some(Arc::clone(&resolved));
    Ok(resolved)
}

impl<'a> Compiler<'a> {
    pub(super) fn node(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
    ) -> Result<Rect, String> {
        self.compile_tree(id, parent, requested, false, true, 0)
    }

    pub(super) fn compile_node(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
    ) -> Result<Rect, String> {
        self.compile_tree(id, parent, requested, inherited_outline, false, 0)
    }

    #[cfg(test)]
    pub(super) fn compile_node_at_depth(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
        depth: usize,
    ) -> Result<Rect, String> {
        self.compile_tree(id, parent, requested, inherited_outline, true, depth)
    }

    fn compile_tree(
        &mut self,
        id: &str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
        use_fragments: bool,
        initial_depth: usize,
    ) -> Result<Rect, String> {
        let root_id: &'a str = self
            .doc
            .nodes
            .get(id)
            .map(|node| node.id.as_str())
            .ok_or_else(|| format!("Missing node {id}"))?;
        let mut stack: Vec<Box<CompileFrame<'a>>> = Vec::new();
        let mut pending = Some(PendingEntry {
            id: root_id,
            parent,
            requested,
            inherited_outline,
            use_fragments,
            depth: initial_depth,
        });
        let mut completed: Option<Rect> = None;

        loop {
            if let Some(entry) = pending.take() {
                if entry.depth > MAX_COMPILE_DEPTH {
                    return Err(DEPTH_EXCEEDED_ERROR.into());
                }
                let mut effective_outline = entry.inherited_outline;
                let mut fragment_begin = None;
                if entry.use_fragments {
                    crate::render_cancellation::checkpoint()?;
                    let n = &self.doc.nodes[entry.id];
                    // An ancestor can change the optical meaning without changing a child's
                    // authored paint. Do not reuse standalone subtree color fragments here.
                    if entry.inherited_outline
                        || (n.mask && matches!(n.mask_type.as_deref(), Some("outline" | "shape")))
                    {
                        effective_outline = true;
                    } else if let Some(bounds) = self.try_replay_fragment(entry.id)? {
                        completed = Some(bounds);
                        continue;
                    } else {
                        fragment_begin = Some(self.compiled_order.len());
                        effective_outline = false;
                    }
                }
                match self.enter_compile_node(
                    entry.id,
                    entry.parent,
                    entry.requested,
                    effective_outline,
                    entry.depth,
                    fragment_begin,
                )? {
                    EnterOutcome::Done(bounds) => {
                        if let Some(begin) = fragment_begin {
                            self.retain_fragment(entry.id, begin, bounds)?;
                        }
                        completed = Some(bounds);
                    }
                    EnterOutcome::Continue(frame) => {
                        stack.push(frame);
                    }
                }
                continue;
            }

            if let Some(child_bounds) = completed.take() {
                let Some(parent_frame) = stack.last_mut() else {
                    return Ok(child_bounds);
                };
                if let Some(child_id) = parent_frame.active_child.take() {
                    let mut b = child_bounds;
                    let parent_node = parent_frame.node(self.doc);
                    if parent_node.clip {
                        b = b.intersect(parent_frame.own);
                        // Apply this parent's backdrop after standalone child-fragment
                        // capture. A reused child can then pick up a new board color.
                        if let Some(lens) = self.doc.nodes.get(child_id)
                            && lens.backdrop_effect().is_some()
                            && let Some(compiled) = self.nodes.get_mut(child_id)
                            && compiled.rotated_backdrop_bounds.is_some()
                        {
                            compiled.sketch_backdrop_base =
                                crate::sketch_progressive_blur::clipped_backdrop_base(
                                    self.doc,
                                    parent_node,
                                    lens,
                                )
                                .map(|pixel| pixel.0);
                        }
                    }
                    parent_frame.rect = parent_frame.rect.union(b);
                }
            }

            let Some(top) = stack.last_mut() else {
                return Err("GPU compiler frame stack underflow".into());
            };
            if let Some(child_id) = top.children.next_child() {
                top.active_child = Some(child_id);
                pending = Some(PendingEntry {
                    id: child_id,
                    parent: top.matrix,
                    requested: top.source_region,
                    inherited_outline: top.geometric,
                    use_fragments: true,
                    depth: top.depth + 1,
                });
                continue;
            }

            let finished = stack
                .pop()
                .ok_or_else(|| "GPU compiler frame stack underflow".to_string())?;
            let id = finished.id;
            let fragment_begin = finished.fragment_begin;
            let bounds = self.finish_compile_node(finished)?;
            if let Some(begin) = fragment_begin {
                self.retain_fragment(id, begin, bounds)?;
            }
            completed = Some(bounds);
        }
    }

    #[inline(never)]
    fn enter_compile_node(
        &mut self,
        id: &'a str,
        parent: Transform,
        requested: Option<Rect>,
        inherited_outline: bool,
        depth: usize,
        fragment_begin: Option<usize>,
    ) -> Result<EnterOutcome<'a>, String> {
        crate::render_cancellation::checkpoint()?;
        let authored = &self.doc.nodes[id];
        let geometric = inherited_outline
            || (authored.mask && matches!(authored.mask_type.as_deref(), Some("outline" | "shape")));
        let outline = authored.outline_mask_node(inherited_outline).map(Box::new);
        let n = outline.as_deref().unwrap_or(authored);
        if !n.visible {
            return Ok(EnterOutcome::Done(Rect::default()));
        }
        let analytic_region = if let Some(regions) = &self.analytic_regions {
            let Some(region) = regions.get(id) else {
                return Ok(EnterOutcome::Done(Rect::default()));
            };
            Some(Box::new(region.clone()))
        } else {
            None
        };
        let staged_region = if let Some(stages) = &self.stages {
            let Some(region) = stages.node_regions.get(id) else {
                // The reverse painter proof did not demand this node in any
                // prefix. Wider independent leaf allocations must not revive it.
                return Ok(EnterOutcome::Done(Rect::default()));
            };
            Some(*region)
        } else {
            None
        };
        // Keep the immutable owner alive independently of the mutable compiler.
        // Borrowing one entry avoids cloning both per-node stroke vectors.
        let prepared_owner = Arc::clone(&self.prepared);
        let prepared = prepared_owner.get(id);
        if prepared.is_some_and(|p| p.support_culled)
            || (self.tile_local_cull
                && prepared.is_none()
                && self
                    .world_support
                    .as_deref()
                    .is_some_and(|ws| ws.culls(id, self.camera, self.emitted_guard)))
        {
            return Ok(EnterOutcome::Done(Rect::default()));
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
                return Ok(EnterOutcome::Done(rect));
            }
        }
        if requested.is_some_and(|region| {
            prepared.is_some_and(|p| backdrop_output_bounds(n, p).intersect(region).empty())
        }) {
            return Ok(EnterOutcome::Done(Rect::default()));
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
            return Ok(EnterOutcome::Done(Rect::default()));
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
            return Ok(EnterOutcome::Done(Rect::default()));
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
            return Ok(EnterOutcome::Done(Rect::default()));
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
                (Some(p), Some(region)) => self.filter_planes(n, p, region)?.map(Box::new),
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
                    )
                    .map(Box::new),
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
                    return Ok(EnterOutcome::Done(bounds));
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
            return Ok(EnterOutcome::Done(Rect::default()));
        }
        if !geometric
            && requested.is_none()
            && self.stages.is_none()
            && self.analytic_regions.is_none()
            && self.wide_image_gaussians.is_empty()
            && !self.source_filter_fields
            && prepared.is_some_and(|p| p.subtree_cullable && p.bounds.intersect(extent).empty())
        {
            return Ok(EnterOutcome::Done(Rect::default()));
        }
        if self.prune_backdrop_output
            && prepared
                .as_ref()
                .is_some_and(|p| backdrop_output_bounds(n, p).intersect(extent).empty())
        {
            return Ok(EnterOutcome::Done(Rect::default()));
        }
        // Defer `self.paths.get(id)` + `Arc::clone` until a branch actually
        // touches local paths (skipped on ~85% of prepared fill-only leaves).
        let mut cached_paths: Option<crate::path::SharedPaths> = None;
        let needs_own = prepared.is_none()
            || n.clip
            || (self.profile == crate::fidelity::RasterProfile::Analytic
                && n.effects.iter().any(|e| e.visible && e.zoom_blur.is_some()));
        let rect = if needs_own {
            let shared =
                resolve_node_paths(self.doc, self.fonts, id, n, &mut cached_paths, self.paths)?;
            let (fill_path, stroke_path) = shared.pair();
            crate::geometry_snapshot::pair_control_bounds(fill_path, stroke_path, matrix)
        } else {
            Rect::default()
        };
        let own = rect;
        // `outline_mask_node` never alters children or `boolean_operation`, so
        // `authored.render_children()` matches `n.render_children()` while
        // keeping lifetime `'a`.
        let children_slice: &'a [String] =
            if source_filter_field.as_ref().is_some_and(|f| f.gaussian) {
                &[][..]
            } else {
                authored.render_children()
            };
        let children = if children_slice.is_empty() {
            PendingChildren::Empty
        } else {
            let start = if self.source_filter_fields && self.stages.is_none() && !geometric {
                source_region.map_or(0, |r| {
                    source_occlusion::start(self.doc, &prepared_owner, children_slice, r)
                })
            } else {
                0
            };
            let mask = self.doc.mask_child(n).map(|m| m.id.as_str());
            let visible_children = if mask.is_none()
                && !geometric
                && !self.has_sketch_masks
                && self.stages.is_none()
                && self.backdrop_outputs.is_empty()
                && self.shadow_outputs.is_empty()
                && !self.gaussian_regions
                && !self.source_filter_fields
                && self.wide_image_gaussians.is_empty()
                && self.analytic_regions.is_none()
                && !self.retain_fragments
                && let Some(ws) = self.world_support.as_deref()
            {
                let child_guard = source_region
                    .unwrap_or(self.extent)
                    .union(self.emitted_guard);
                ws.visible_child_indices(id, children_slice, self.camera, child_guard)?
            } else {
                None
            };
            match visible_children {
                Some(indices) => PendingChildren::Indexed {
                    slice: children_slice,
                    indices,
                    start,
                    cursor: 0,
                },
                None => PendingChildren::All {
                    slice: children_slice,
                    start,
                    mask,
                    next: 0,
                },
            }
        };

        Ok(EnterOutcome::Continue(Box::new(CompileFrame {
            id,
            depth,
            geometric,
            requested,
            fragment_begin,
            outline,
            matrix,
            scale,
            extent,
            own,
            rect,
            source_region,
            omit_backdrop,
            omit_filter,
            has_inactive_gaussian,
            source_filter_field,
            analytic_region,
            wide_image_gaussian,
            uniform_shadow,
            cached_paths,
            children,
            active_child: None,
        })))
    }

    #[inline(never)]
    fn finish_compile_node(&mut self, mut frame: Box<CompileFrame<'a>>) -> Result<Rect, String> {
        let id = frame.id;
        let prepared_owner = Arc::clone(&self.prepared);
        let prepared = prepared_owner.get(id);
        let n_ref = frame.outline.as_deref().unwrap_or(&self.doc.nodes[id]);
        let matrix = frame.matrix;
        let scale = frame.scale;
        let extent = frame.extent;
        let own = frame.own;

        let rect = match prepared {
            Some(p) => p.bounds,
            None => {
                let margin = (if self.profile == crate::fidelity::RasterProfile::Analytic {
                    crate::geometry_snapshot::effect_read_halo(self.doc, n_ref, matrix)
                } else {
                    halo(n_ref, matrix)
                }) + (n_ref
                    .strokes
                    .iter()
                    .filter(|s| s.visible)
                    .map(|s| stroke::maximum_width(s) * stroke::allowance_scale(s) * scale)
                    .fold(0., f64::max))
                .ceil() as i32
                    + 2;
                frame.rect.expand(margin)
            }
        }
        .intersect(extent);
        let rect = if self.profile == crate::fidelity::RasterProfile::Analytic {
            crate::zoom_support::isolated_leaf_extent(n_ref, matrix, own, rect)
        } else {
            rect
        };
        if rect.empty() {
            return Ok(rect);
        }
        // The retained tile still owns every sample outside this demand.
        // Keep the original guard, extent and any clip/mask sources. Only
        // omit leaf programs that the scoped compositor would never consume.
        if !frame.geometric
            && !n_ref.mask
            && n_ref.render_children().is_empty()
            && prepared.is_some()
            && self
                .canonical_tile_demand
                .is_some_and(|demand| demand.misses(rect))
        {
            return Ok(rect);
        }

        let full_gaussian = if self.gaussian_regions
            && !frame.omit_filter
            && !frame.has_inactive_gaussian
            && frame.source_filter_field.is_none()
            && frame.analytic_region.is_none()
            && frame.wide_image_gaussian.is_none()
        {
            frame
                .requested
                .and_then(|output| gaussian_region_plan(n_ref, matrix, output.intersect(rect)))
        } else {
            None
        };
        let reduced = if frame.source_filter_field.is_none()
            && self.gaussian_reduction > 1
            && self
                .doc
                .color_management
                .as_ref()
                .is_some_and(|c| c.document_space == crate::color::ColorSpace::Srgb)
        {
            let candidate = if self.gaussian_regions && !frame.omit_filter {
                frame.requested.and_then(|output| {
                    gaussian_region_plan_above(n_ref, matrix, output.intersect(rect), 128.)
                })
            } else {
                None
            };
            match candidate {
                Some(plan) => {
                    let shared = resolve_node_paths(
                        self.doc,
                        self.fonts,
                        id,
                        n_ref,
                        &mut frame.cached_paths,
                        self.paths,
                    )?;
                    let (fill_path, _) = shared.pair();
                    reduced_gaussian_source(
                        n_ref,
                        matrix,
                        &plan,
                        fill_path,
                        self.gaussian_reduction,
                    )
                }
                None => None,
            }
        } else {
            None
        };
        let fill_contours = match &reduced {
            Some((_, contours)) => Arc::clone(contours),
            None => match prepared {
                Some(p) => Arc::clone(&p.fill),
                None => {
                    let shared = resolve_node_paths(
                        self.doc,
                        self.fonts,
                        id,
                        n_ref,
                        &mut frame.cached_paths,
                        self.paths,
                    )?;
                    let (fill_path, _) = shared.pair();
                    let fill = fill_path.flatten(matrix, 0.015625)?;
                    let round = if self.compatible {
                        None
                    } else {
                        crate::sketch_round::fill(self.doc, n_ref, matrix)
                    };
                    Arc::new(round.unwrap_or(fill))
                }
            },
        };
        let fill_rect = reduced.as_ref().map_or(rect, |(plan, _)| plan.source);
        let rule = if n_ref.kind == "text" || !n_ref.fill_even_odd() {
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
                prepared.map(|p| p.fill_program_bounds)
            },
            Some(&fill_contours),
        )?;
        let inverse = matrix.inverse_composed(rect)?;
        let rgba8 = self.compatible;
        let has_image_paint = n_ref.fills.iter().any(|p| p.visible && p.kind == "image")
            || n_ref
                .strokes
                .iter()
                .any(|s| s.visible && s.paint.kind == "image");
        let sketch_bitmap_sampling = !rgba8
            && has_image_paint
            && self.doc.color_management.is_none()
            && crate::interop::sketch_binding(
                self.doc,
                n_ref,
                crate::interop::SKETCH_SOURCE_BITMAP,
            ) == Some("true");
        let strokes = self.compile_node_strokes(
            id,
            n_ref,
            prepared,
            &mut frame.cached_paths,
            (matrix, inverse, scale, rect, sketch_bitmap_sampling),
        )?;
        let gaussian_region = reduced.map(|(plan, _)| plan).or(full_gaussian);
        let backdrop_fill_bounds = match prepared.and_then(|p| p.fill_bounds) {
            Some(bounds) => Some(bounds),
            None => {
                let shared = resolve_node_paths(
                    self.doc,
                    self.fonts,
                    id,
                    n_ref,
                    &mut frame.cached_paths,
                    self.paths,
                )?;
                crate::bounds::path_bounds(shared.pair().0, matrix)
            }
        };
        self.compiled_order.push(id.to_owned());
        let gpu_node = self.build_gpu_node(
            &mut frame,
            prepared,
            GpuNodeBuildInputs {
                rect,
                inverse,
                sketch_bitmap_sampling,
                fill,
                strokes,
                gaussian_region,
                backdrop_fill_bounds,
            },
        )?;
        self.nodes.insert(id.to_owned(), *gpu_node);
        let n_ref = frame.outline.as_deref().unwrap_or(&self.doc.nodes[id]);
        for (fx_idx, fx) in n_ref.effects.iter().enumerate().filter(|(_, e)| e.visible) {
            let key = crate::sketch_shadow_optics::spread_path_key(id, fx);
            if !self.shadow_spread_paths.contains_key(&key)
                && let Some(contours) =
                    crate::sketch_shadow_optics::spread_shape_contours(self.doc, n_ref, fx, matrix)?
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

    #[inline(never)]
    fn compile_node_strokes(
        &mut self,
        id: &str,
        n: &Node,
        prepared: Option<&crate::geometry_snapshot::Prepared>,
        cached_paths: &mut Option<crate::path::SharedPaths>,
        geom: (Transform, Transform, f64, Rect, bool),
    ) -> Result<Vec<GpuStroke>, String> {
        let (matrix, inverse, scale, rect, sketch_bitmap_sampling) = geom;
        let rgba8 = self.compatible;
        let mut strokes = Vec::new();
        let has_ink_stroke = n
            .strokes
            .iter()
            .any(|s| crate::individual_stroke::stroke_has_ink(n, s));
        let stroke_paths_shared = if has_ink_stroke {
            Some(resolve_node_paths(
                self.doc,
                self.fonts,
                id,
                n,
                cached_paths,
                self.paths,
            )?)
        } else {
            None
        };
        let fill_empty = stroke_paths_shared
            .as_ref()
            .is_some_and(|shared| shared.pair().0.commands.is_empty());
        let has_open_subpath = prepared.is_none()
            && !fill_empty
            && stroke_paths_shared.as_ref().is_some_and(|shared| {
                shared
                    .pair()
                    .1
                    .commands
                    .chunk_by(|_, next| !matches!(next, crate::path::Command::Move(_)))
                    .any(|contour| {
                        !contour.is_empty()
                            && !matches!(contour.last(), Some(crate::path::Command::Close))
                    })
            });
        for (index, s) in n
            .strokes
            .iter()
            .enumerate()
            .filter(|(_, s)| crate::individual_stroke::stroke_has_ink(n, s))
        {
            let stroke_path = stroke_paths_shared.as_ref().unwrap().pair().1;
            let pre_aligned = crate::individual_stroke::weights_for(n, s).is_some() || fill_empty;
            let (outline, open_outline) = if let Some(p) = prepared {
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
                let mut outline =
                    stroke::expand_path_clipped_to_fill(stroke_path, s, tol.min(1.), tol, 0.)?;
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (Arc::new(outline), None)
            } else if has_open_subpath && s.align != "center" {
                let tol = (0.125 / scale.max(1e-6)).max(1e-6);
                let (mut closed_out, mut open_out) =
                    stroke::expand_path_split_open(stroke_path, s, tol.min(1.), tol, 0.)?;
                for c in &mut closed_out {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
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
                let tol = (0.125 / scale.max(1e-6)).max(1e-6);
                let mut outline = stroke::expand_path(stroke_path, s, tol.min(1.), tol, 0.)?;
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
                    prepared.map(|p| p.stroke_program_bounds[index]),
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
                    prepared.map(|p| p.stroke_program_bounds[index]),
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
        Ok(strokes)
    }

    #[inline(never)]
    fn build_gpu_node(
        &self,
        frame: &mut CompileFrame<'a>,
        prepared: Option<&crate::geometry_snapshot::Prepared>,
        inputs: GpuNodeBuildInputs,
    ) -> Result<Box<GpuNode>, String> {
        let GpuNodeBuildInputs {
            rect,
            inverse,
            sketch_bitmap_sampling,
            fill,
            strokes,
            gaussian_region,
            backdrop_fill_bounds,
        } = inputs;
        let id = frame.id;
        let n = frame.outline.as_deref().unwrap_or(&self.doc.nodes[id]);
        let matrix = frame.matrix;
        let scale = frame.scale;
        let extent = frame.extent;
        let rgba8 = self.compatible;
        let source_filter_field = frame.source_filter_field.take().map(|b| *b);
        let analytic_region = frame.analytic_region.take().map(|b| *b);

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
        let sketch_gradient = self.profile == crate::fidelity::RasterProfile::Analytic
            && !frame.geometric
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
        let fills = n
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
                    let mut paint = paint.with_sketch_bitmap_sampling(sketch_bitmap_sampling);
                    paint.sketch_cover_fill_footprint = self.profile
                        == crate::fidelity::RasterProfile::Analytic
                        && crate::paint::sketch_cover_fill_footprint(self.doc, n, p);
                    paint.sketch_gradient = sketch_gradient;
                    if sketch_gradient {
                        paint.fixed_gradient = None;
                    }
                    if matches!(
                        p.kind.as_str(),
                        "linear" | "radial" | "angular" | "diamond" | "image" | "mesh" | "shader"
                    ) && let Some(projection) = n.copied_paint_projection()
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
            .collect::<Result<_, String>>()?;
        let effects: Vec<crate::scene::Effect> = n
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
                        !(opaque_coverage && e.kind == "shadow" && e.effective_blend() == "normal")
                            && !(frame.omit_backdrop && e.kind == "background-blur")
                            && !frame.omit_filter
                    }
            })
            .cloned()
            .enumerate()
            .map(|(_effect_index, mut e)| {
                if e.kind == "shadow" && !rgba8 && self.doc.color_management.is_none() && scale > 0.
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
                        let adjusted = crate::effects::figma_export_tent_radius(device_radius);
                        if adjusted != device_radius {
                            // The shader multiplies this radius by the same
                            // matrix scale, so CPU and GPU share the bias.
                            e.radius = adjusted / scale;
                        }
                    }
                }
                e
            })
            .collect();
        let shader_effects = crate::shader_bake::bake_gpu_shader_effects(
            self.doc,
            &effects,
            inverse,
            [n.width, n.height],
            rect,
            self.doc.color_management,
        )?;
        Ok(Box::new(GpuNode {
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
            analytic_region,
            uniform_inner_shadow: frame.uniform_shadow.is_some().then_some(true),
            wide_image_gaussian: frame.wide_image_gaussian,
            optical_prefix_next: None,
            source_filter_field,
            gaussian_region,
            opaque_coverage,
            shadow_paint_alpha: n
                .effects
                .iter()
                .any(|effect| {
                    effect.visible
                        && (n.knock_out_outer_shadow(effect)
                            || (effect.kind == "shadow"
                                && effect.show_shadow_behind_node == Some(true)
                                && n.has_visible_fill()))
                })
                .then(|| n.effective_shadow_paint_alpha(self.doc.color_management))
                .filter(|alpha| *alpha < 1.),
            passthrough: self.doc.node_passes_backdrop(n),
            backdrop_box: crate::coverage::backdrop_box(
                backdrop_fill_bounds,
                self.stages
                    .as_ref()
                    .and_then(|s| s.backdrop_inputs.get(id))
                    .copied()
                    .unwrap_or(extent),
            ),
            sketch_backdrop_base: None,
            rotated_backdrop_bounds: n.backdrop_effect().and_then(|fx| {
                crate::sketch_progressive_blur::RotatedBackdrop::for_node(self.doc, n, fx, matrix)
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
            separate_outer_shadows: n.separates_translucent_container_shadow(),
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
            shader_effects,
            tint: tints.first().cloned(),
            tints,
            fill,
            fills,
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
            effects,
            #[cfg(not(target_arch = "wasm32"))]
            device_layer_blurs,
        }))
    }
}

struct GpuNodeBuildInputs {
    rect: Rect,
    inverse: Transform,
    sketch_bitmap_sampling: bool,
    fill: super::GpuPath,
    strokes: Vec<GpuStroke>,
    gaussian_region: Option<super::GaussianRegion>,
    backdrop_fill_bounds: Option<crate::bounds::Bounds>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::renderer::{Engine, RenderOptions};
    use serde_json::{Map, Value, json};

    fn nested_document(depth: usize, mixed_features: bool, leaf_fade: bool) -> String {
        let mut nodes = Map::new();
        for level in 0..depth {
            let id = format!("g{level}");
            let child = if level + 1 == depth {
                "leaf".to_string()
            } else {
                format!("g{}", level + 1)
            };
            let mut node = if mixed_features && level % 4 == 1 {
                json!({
                    "id": id,
                    "kind": "frame",
                    "width": 64,
                    "height": 64,
                    "clip": true,
                    "children": [child]
                })
            } else if mixed_features && level % 4 == 2 {
                json!({
                    "id": id,
                    "kind": "group",
                    "width": 64,
                    "height": 64,
                    "blend": "normal",
                    "opacity": 0.98,
                    "children": [child]
                })
            } else {
                json!({
                    "id": id,
                    "kind": "group",
                    "width": 64,
                    "height": 64,
                    "blend": "pass-through",
                    "children": [child]
                })
            };
            if mixed_features && level == 0 {
                // Exercise outline mask inheritance and effects within the deep chain.
                nodes.insert(
                    "outline-mask".into(),
                    json!({
                        "id": "outline-mask",
                        "kind": "rectangle",
                        "width": 64,
                        "height": 64,
                        "mask": true,
                        "maskType": "outline",
                        "fills": [{"kind": "solid", "color": "#ffffff"}]
                    }),
                );
                node["children"] = json!(["outline-mask", child]);
            }
            nodes.insert(id, node);
        }
        let mut leaf = json!({
            "id": "leaf",
            "kind": "rectangle",
            "width": 24,
            "height": 24,
            "transform": [1, 0, 0, 1, 8, 8],
            "fills": [{"kind": "solid", "color": "#336699"}],
            "strokes": [{"paint": {"kind": "solid", "color": "#112233"}, "width": 2}]
        });
        if mixed_features {
            leaf["effects"] = json!([{
                "kind": "shadow",
                "color": "#000000",
                "x": 2,
                "y": 2,
                "radius": 4,
                "spread": 0,
                "opacity": 0.4,
                "visible": true
            }]);
        }
        if leaf_fade {
            leaf["sketchFade"] = json!({
                "enabled": true,
                "radial": false,
                "from": [0, 0.5],
                "to": [1, 0.5],
                "ellipse": 0,
                "stops": [{"position": 0, "alpha": 1}, {"position": 1, "alpha": 0}]
            });
        }
        nodes.insert("leaf".into(), leaf);
        json!({
            "schemaVersion": if leaf_fade { 38 } else if mixed_features { 4 } else { 1 },
            "id": "deep-gpu-doc",
            "name": "Deep GPU Nesting",
            "pages": [{"id": "p", "name": "p", "children": ["g0"], "background": "#ffffff"}],
            "nodes": Value::Object(nodes)
        })
        .to_string()
    }

    #[test]
    fn compile_gpu_handles_depth_64_on_2mib_stack_and_fails_closed_at_depth_65() {
        let handle = std::thread::Builder::new()
            .name("gpu-compile-2mib-unit".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(|| {
                assert!(
                    std::mem::size_of::<CompileFrame<'_>>() <= 512,
                    "CompileFrame grew unexpectedly: {} bytes",
                    std::mem::size_of::<CompileFrame<'_>>()
                );
                let opts_json = json!({
                    "pageId": "p",
                    "width": 64,
                    "height": 64,
                    "transparent": true,
                    "rasterProfile": "figma",
                    "view": {"x": 0, "y": 0, "zoom": 1}
                })
                .to_string();
                let opts: RenderOptions = serde_json::from_str(&opts_json).unwrap();

                // 1. Plain depth-64 passthrough chain (matching #6931 crash reproducer).
                let mut engine = Engine::new();
                engine
                    .load_document(&nested_document(64, false, false))
                    .unwrap();
                let scene = engine
                    .compile_gpu(&opts)
                    .expect("depth 64 passthrough chain must compile on 2 MiB stack");
                assert!(scene.nodes.contains_key("g0"));
                assert!(scene.nodes.contains_key("leaf"));
                let packet = engine
                    .compile_gpu_packet_request(&opts_json)
                    .expect("depth 64 packet compile must succeed on 2 MiB stack");
                assert!(!packet.is_empty());

                // 2. Depth-64 mixed groups, clipped frames, outline mask, stroke, and shadow.
                let mut mixed_engine = Engine::new();
                mixed_engine
                    .load_document(&nested_document(64, true, false))
                    .unwrap();
                let mixed_scene = mixed_engine
                    .compile_gpu(&opts)
                    .expect("depth 64 mixed tree must compile on 2 MiB stack");
                assert!(mixed_scene.nodes.contains_key("outline-mask"));
                assert!(mixed_scene.nodes.contains_key("leaf"));

                // 3. Depth 65 (a valid depth-64 authored document whose lowered Sketch Fade
                // wrapper pushes children to depth 65) fails closed cleanly instead of aborting.
                let mut fade_engine = Engine::new();
                fade_engine
                    .load_document(&nested_document(64, false, true))
                    .unwrap();
                let fade_err = match fade_engine.compile_gpu(&opts) {
                    Err(err) => err,
                    Ok(_) => panic!("depth 65 lowered render tree must fail closed"),
                };
                assert!(
                    fade_err.contains("GPU scene nesting exceeds 64"),
                    "unexpected depth-65 error: {fade_err}"
                );

                // 4. Direct Compiler depth boundary: depth == 64 accepted, depth == 65 rejected.
                let leaf_doc: Document = serde_json::from_value(json!({
                    "schemaVersion": 1,
                    "id": "d",
                    "name": "d",
                    "pages": [{"id": "p", "name": "p", "children": ["leaf"], "background": "#ffffff"}],
                    "nodes": {
                        "leaf": {
                            "id": "leaf",
                            "kind": "rectangle",
                            "width": 16,
                            "height": 16,
                            "fills": [{"kind": "solid", "color": "#336699"}]
                        }
                    }
                }))
                .unwrap();
                let fonts = crate::font::Fonts::default();
                let mut paths = HashMap::new();
                let mut compiler = Compiler {
                    doc: &leaf_doc,
                    fonts: &fonts,
                    paths: &mut paths,
                    extent: Rect::new(0, 0, 64, 64),
                    prepared: Arc::new(HashMap::new()),
                    world_support: None,
                    camera: Transform::default(),
                    emitted_guard: Rect::new(0, 0, 64, 64),
                    tile_local_cull: false,
                    has_sketch_masks: false,
                    retain_fragments: false,
                    compatible: true,
                    profile: crate::fidelity::RasterProfile::Figma,
                    interactive_effects: false,
                    large_packet: false,
                    gaussian_regions: false,
                    gaussian_reduction: 0,
                    source_filter_fields: false,
                    prune_backdrop_output: false,
                    backdrop_outputs: HashMap::new(),
                    shadow_outputs: HashMap::new(),
                    stages: None,
                    analytic_regions: None,
                    wide_image_gaussians: HashMap::new(),
                    analytic_foreground_tile: false,
                    uniform_shadow_tiles: false,
                    canonical_tile_demand: None,
                    cull_empty_gaussian: false,
                    curves: Vec::new(),
                    area_paths: rustc_hash::FxHashMap::default(),
                    fragment_programs: Vec::new(),
                    fragment_rebindings: Vec::new(),
                    device_shift: None,
                    keep_program_phase: false,
                    fragments: super::super::fragments::FragmentCache::default(),
                    fragment_targets: std::collections::HashSet::new(),
                    compiled_order: Vec::new(),
                    programs: super::super::ProgramCache::default(),
                    shadow_spread_paths: std::collections::BTreeMap::new(),
                    nodes: std::collections::BTreeMap::new(),
                    vertices: Vec::new(),
                };
                compiler
                    .compile_node_at_depth("leaf", Transform::default(), None, false, 64)
                    .expect("depth 64 must be accepted");
                let err = compiler
                    .compile_node_at_depth("leaf", Transform::default(), None, false, 65)
                    .expect_err("depth 65 must fail closed");
                assert_eq!(err, DEPTH_EXCEEDED_ERROR);
            })
            .expect("spawn 2 MiB stack thread");
        handle
            .join()
            .expect("2 MiB stack thread must not panic or overflow");
    }
}
