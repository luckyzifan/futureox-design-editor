//! Explicit heap-stack implementation of `Compositor::draw_list`.
//!
//! Coherent 4-plane rendering previously recursed through `draw_list` /
//! `draw_list_inner`, whose unoptimized debug stack frame carried multiple
//! `[f32; 256]` uniform blocks and temporary vectors and overflowed 1–2 MiB
//! worker threads around depth ~22—well before the `depth > 64` guard.
//! Driving traversal with an explicit heap `Vec<DrawListFrame>` keeps native
//! call-stack usage O(1) while preserving exact draw order, surface release
//! timing, `inherited_tints` scoping, and the `depth > 64` / `visited > 20000`
//! fail-closed guards.

use super::{BatchInstance, Compositor, leaf_instances, node_tints, optical_batch};
use crate::device::{Surface, parameters};
use foldhash::{HashMap, HashMapExt};
use futureox_design_kernel::{
    gpu::{GpuNode, GpuPaint},
    math::Rect,
};

struct DrawListNodeState<'c> {
    node: &'c GpuNode,
    masks: Vec<Surface>,
    coverage: Option<Vec<Surface>>,
    tint_depth: usize,
    inherited_tints: Vec<&'c GpuPaint>,
    has_children: bool,
}

enum DrawListResume<'c> {
    None,
    OpticalPrefixPaintBefore,
    Passthrough {
        node: &'c GpuNode,
        combined: Option<Vec<Surface>>,
    },
    InPlace {
        node: &'c GpuNode,
    },
    MaskTarget {
        state: Box<DrawListNodeState<'c>>,
        layers: Vec<Surface>,
        mask_id: &'c String,
    },
    MaskContent {
        state: Box<DrawListNodeState<'c>>,
        layers: Vec<Surface>,
        mask_targets: Vec<Surface>,
    },
    Children {
        state: Box<DrawListNodeState<'c>>,
    },
}

struct DrawListFrame<'c> {
    expanded: Vec<&'c String>,
    at: usize,
    targets: Vec<Surface>,
    clip: Option<[Surface; 4]>,
    depth: usize,
    omit_optics: bool,
    optical_prefix: Option<(&'c str, Vec<Surface>)>,
    paint_before: Option<&'c String>,
    resume: DrawListResume<'c>,
}

enum StepAction<'c> {
    Push(Box<DrawListFrame<'c>>),
    Done,
}

fn surface_quad(surfaces: &[Surface]) -> Result<[Surface; 4], String> {
    if surfaces.len() != 4 {
        return Err("Expected four coherent sample planes".into());
    }
    Ok([surfaces[0], surfaces[1], surfaces[2], surfaces[3]])
}

fn build_draw_list_frame<'c>(
    scene: &'c futureox_design_kernel::gpu::GpuScene,
    ids: impl IntoIterator<Item = &'c String>,
    targets: Vec<Surface>,
    clip: Option<[Surface; 4]>,
    depth: usize,
    omit_optics: bool,
) -> Result<DrawListFrame<'c>, String> {
    if depth > 64 {
        return Err("Native GPU scene nesting exceeds 64".into());
    }
    // Pure pass-through scopes have no rendering boundary. Flatten only
    // those scopes so adjacent leaves can share a batch without reordering.
    let mut expanded = Vec::new();
    let mut pending: Vec<(&'c String, usize)> = ids.into_iter().map(|id| (id, depth)).collect();
    pending.reverse();
    let mut visited = 0usize;
    while let Some((id, level)) = pending.pop() {
        visited += 1;
        if level > 64 || visited > 20000 {
            return Err("Native GPU scene nesting exceeds its work budget".into());
        }
        let flatten = scene.nodes.get(id).is_some_and(|n| {
            n.passthrough
                && n.opacity == 1.
                && !n.clip
                && n.fills.is_empty()
                && n.strokes.is_empty()
                && n.effects.is_empty()
                && n.mask_id.is_none()
        });
        if flatten {
            pending.extend(
                scene.nodes[id]
                    .children
                    .iter()
                    .rev()
                    .map(|child_id| (child_id, level + 1)),
            );
        } else {
            expanded.push(id);
        }
    }
    Ok(DrawListFrame {
        expanded,
        at: 0,
        targets,
        clip,
        depth,
        omit_optics,
        optical_prefix: None,
        paint_before: None,
        resume: DrawListResume::None,
    })
}

impl<'c> Compositor<'_, '_, 'c> {
    pub(super) fn draw_list(
        &mut self,
        ids: &'c [String],
        targets: Vec<Surface>,
        clip: Option<&[Surface]>,
        depth: usize,
    ) -> Result<Vec<Surface>, String> {
        let clip_quad = clip.map(surface_quad).transpose()?;
        let root = self.make_draw_list_frame(ids.iter(), targets, clip_quad, depth, false)?;
        let mut stack = vec![root];
        let mut child_result: Option<Vec<Surface>> = None;

        loop {
            if let Some(result) = child_result.take() {
                let Some(frame) = stack.last_mut() else {
                    return Ok(result);
                };
                if let Some(next_frame) = self.resume_draw_list_frame(frame, result)? {
                    stack.push(*next_frame);
                    continue;
                }
            }
            let action = {
                let frame = stack
                    .last_mut()
                    .ok_or_else(|| "Compositor draw_list stack underflow".to_string())?;
                self.step_draw_list_frame(frame)?
            };
            match action {
                StepAction::Push(next_frame) => stack.push(*next_frame),
                StepAction::Done => {
                    let finished = stack
                        .pop()
                        .ok_or_else(|| "Compositor draw_list stack underflow".to_string())?;
                    if let Some((_, planes)) = finished.optical_prefix {
                        self.frame.release(&planes);
                    }
                    child_result = Some(finished.targets);
                }
            }
        }
    }

    fn make_draw_list_frame(
        &self,
        ids: impl IntoIterator<Item = &'c String>,
        targets: Vec<Surface>,
        clip: Option<[Surface; 4]>,
        depth: usize,
        omit_optics: bool,
    ) -> Result<DrawListFrame<'c>, String> {
        build_draw_list_frame(self.scene, ids, targets, clip, depth, omit_optics)
    }

    fn resume_draw_list_frame(
        &mut self,
        frame: &mut DrawListFrame<'c>,
        result: Vec<Surface>,
    ) -> Result<Option<Box<DrawListFrame<'c>>>, String> {
        let resume = std::mem::replace(&mut frame.resume, DrawListResume::None);
        match resume {
            DrawListResume::OpticalPrefixPaintBefore => {
                if let Some((_, base)) = &mut frame.optical_prefix {
                    *base = result;
                }
                Ok(None)
            }
            DrawListResume::Passthrough { node, combined } => {
                frame.targets = result;
                if let Some(combined) = combined {
                    self.frame.release(&combined);
                }
                self.release_path_mask(&node.fill);
                Ok(None)
            }
            DrawListResume::InPlace { node } => {
                frame.targets = result;
                self.release_path_mask(&node.fill);
                Ok(None)
            }
            DrawListResume::MaskTarget {
                state,
                layers,
                mask_id,
            } => {
                let mut mask_targets = result;
                if self
                    .scene
                    .nodes
                    .get(mask_id)
                    .is_some_and(|n| n.mask_type.as_deref() == Some("luminance"))
                {
                    for target in &mut mask_targets {
                        let next = self.frame.run(30., target.rect, &[*target], |_| {})?;
                        self.frame.release(&[*target]);
                        *target = next;
                    }
                }
                let content = self.allocate_masked_content(state.node, &layers)?;
                let children: Vec<&'c String> = state
                    .node
                    .children
                    .iter()
                    .filter(|id| *id != mask_id)
                    .collect();
                if children.is_empty() {
                    let layers =
                        self.combine_masked_content(state.node, layers, content, mask_targets)?;
                    self.finish_draw_list_node(
                        *state,
                        layers,
                        &mut frame.targets,
                        frame.clip.as_ref().map(|c| &c[..]),
                    )?;
                    return Ok(None);
                }
                let child_clip = state
                    .node
                    .clip
                    .then(|| surface_quad(&state.masks))
                    .transpose()?;
                let next_frame = self.make_draw_list_frame(
                    children,
                    content,
                    child_clip,
                    frame.depth + 1,
                    false,
                )?;
                frame.resume = DrawListResume::MaskContent {
                    state,
                    layers,
                    mask_targets,
                };
                Ok(Some(Box::new(next_frame)))
            }
            DrawListResume::MaskContent {
                state,
                layers,
                mask_targets,
            } => {
                let layers =
                    self.combine_masked_content(state.node, layers, result, mask_targets)?;
                self.finish_draw_list_node(
                    *state,
                    layers,
                    &mut frame.targets,
                    frame.clip.as_ref().map(|c| &c[..]),
                )?;
                Ok(None)
            }
            DrawListResume::Children { state } => {
                self.finish_draw_list_node(
                    *state,
                    result,
                    &mut frame.targets,
                    frame.clip.as_ref().map(|c| &c[..]),
                )?;
                Ok(None)
            }
            DrawListResume::None => Err("Unexpected compositor draw_list resume state".into()),
        }
    }

    fn step_draw_list_frame(
        &mut self,
        frame: &mut DrawListFrame<'c>,
    ) -> Result<StepAction<'c>, String> {
        let scene = self.scene;
        let fuse_noop = self.plane_fusion() && !scene.float_compositing;
        while frame.at < frame.expanded.len() {
            let current_id = frame.expanded[frame.at];
            if frame
                .optical_prefix
                .as_ref()
                .is_some_and(|(next, _)| *next != current_id.as_str())
            {
                if let Some((_, surfaces)) = frame.optical_prefix.take() {
                    self.frame.release(&surfaces);
                }
                frame.paint_before = None;
            }
            if let Some(prev) = frame.paint_before.take()
                && let Some((_, base)) = &mut frame.optical_prefix
            {
                let base_targets = std::mem::take(base);
                let next_frame = self.make_draw_list_frame(
                    std::iter::once(prev),
                    base_targets,
                    frame.clip,
                    frame.depth,
                    true,
                )?;
                frame.resume = DrawListResume::OpticalPrefixPaintBefore;
                return Ok(StepAction::Push(Box::new(next_frame)));
            }
            let Some(n) = scene.nodes.get(current_id) else {
                frame.at += 1;
                continue;
            };
            frame.at += 1;
            let no_paint = optical_batch::no_paint(n, fuse_noop);
            if no_paint && frame.optical_prefix.is_none() {
                continue;
            }
            let has_prior = frame.optical_prefix.is_some();
            if !frame.omit_optics
                && let Some(next) = n.optical_prefix_next.as_deref().filter(|next| {
                    frame
                        .expanded
                        .get(frame.at)
                        .is_some_and(|id| id.as_str() == *next)
                })
            {
                if let Some(prefix) = &mut frame.optical_prefix {
                    prefix.0 = next;
                } else if futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some() {
                    let planes = frame
                        .targets
                        .iter()
                        .map(|s| self.frame.snapshot(*s))
                        .collect::<Result<Vec<_>, _>>()?;
                    frame.optical_prefix = Some((next, planes));
                }
                if !no_paint
                    && frame.optical_prefix.is_some()
                    && (!n.fills.is_empty() || !n.strokes.is_empty())
                {
                    frame.paint_before = Some(frame.expanded[frame.at - 1]);
                }
            }
            let clip = frame.clip.as_ref().map(|c| &c[..]);
            if no_paint || self.replay_texture(n, &mut frame.targets, clip)? {
                continue;
            }
            if !scene.float_compositing
                && frame.optical_prefix.is_none()
                && let Some(end) = self.try_draw_solid_batch(
                    n,
                    &frame.expanded,
                    frame.at,
                    fuse_noop,
                    &frame.targets,
                    clip,
                )?
            {
                frame.at = end;
                continue;
            }
            if !scene.float_compositing
                && n.opacity == 1.
                && n.blend == "normal"
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.fills
                    .first()
                    .is_some_and(|p| p.opacity == 1. && p.kind != "image" && !p.figma_gradient)
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].blend == "normal"
                && n.fills[0].stops.len() <= 32
            {
                self.draw_single_solid_leaf(n, &frame.targets, clip)?;
                continue;
            }
            if !scene.float_compositing
                && !scene.software_raster
                && n.opacity == 1.
                && n.blend == "normal"
                && !n.passthrough
                && !n.mask
                && n.mask_id.is_none()
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].visible
                && n.fills[0].blend == "normal"
                && (!n.fills[0].figma_gradient || n.direct_partial_gradient)
            {
                self.draw_direct_partial_gradient(n, &mut frame.targets, clip)?;
                continue;
            }
            // Same isolating gradient group as the CPU export: quantize the
            // opaque measured gradient, then scale those bytes by group opacity.
            if !scene.float_compositing
                && !scene.software_raster
                && n.opacity > 0.
                && n.opacity < 1.
                && !n.passthrough
                && n.blend == "normal"
                && n.mask_id.is_none()
                && !n.mask
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.fills.is_empty()
                && n.strokes.is_empty()
                && n.effects.is_empty()
                && n.children.len() == 1
                && scene.nodes.get(&n.children[0]).is_some_and(|child| {
                    !child.passthrough
                        && child.opacity == 1.
                        && child.blend == "normal"
                        && !child.mask
                        && child.mask_id.is_none()
                        && child.children.is_empty()
                        && child.strokes.is_empty()
                        && child.effects.is_empty()
                        && child.fills.len() == 1
                        && child.fills[0].visible
                        && child.fills[0].figma_gradient
                        && child.fills[0].opacity == 1.
                        && child.fills[0].blend == "normal"
                })
            {
                self.draw_isolated_gradient_group(n, &mut frame.targets, clip)?;
                continue;
            }
            let needs_mask = !n.fills.is_empty()
                || n.clip
                || n.strokes.iter().any(|s| s.align != "center")
                || n.effects
                    .iter()
                    .any(|e| e.kind == "glass" || e.kind == "background-blur");
            let masks = if needs_mask {
                self.mask_planes(&n.fill)?.to_vec()
            } else {
                Vec::new()
            };
            let mask_id = n.mask_id.as_ref();
            if n.passthrough
                && n.opacity == 1.
                && mask_id.is_none()
                && n.fills.is_empty()
                && n.strokes.is_empty()
                && n.effects.is_empty()
            {
                if n.children.is_empty() {
                    self.release_path_mask(&n.fill);
                    continue;
                }
                let combined = match (n.clip, clip) {
                    (true, Some(clip_surfaces)) => {
                        let fill_masks = [masks[0], masks[1], masks[2], masks[3]];
                        if let Some(clip_planes) = Self::plane_set(clip_surfaces) {
                            Some(
                                self.combine_planes(fill_masks, clip_planes, n.rect, false)?
                                    .to_vec(),
                            )
                        } else {
                            Some(
                                (0..4)
                                    .map(|i| {
                                        self.combine(masks[i], clip_surfaces[i], n.rect, false)
                                    })
                                    .collect::<Result<Vec<_>, _>>()?,
                            )
                        }
                    }
                    _ => None,
                };
                let child_clip = if let Some(combined_ref) = combined.as_deref() {
                    Some(surface_quad(combined_ref)?)
                } else if n.clip {
                    Some(surface_quad(&masks)?)
                } else {
                    frame.clip
                };
                let targets = std::mem::take(&mut frame.targets);
                let next_frame = self.make_draw_list_frame(
                    n.children.iter(),
                    targets,
                    child_clip,
                    frame.depth + 1,
                    false,
                )?;
                frame.resume = DrawListResume::Passthrough { node: n, combined };
                return Ok(StepAction::Push(Box::new(next_frame)));
            }
            let in_place = clip.is_none()
                && mask_id.is_none()
                && n.opacity == 1.
                && n.blend == "normal"
                && !n.passthrough
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.clip
                && n.fills.first().is_some_and(|p| {
                    p.visible
                        && p.opacity == 1.
                        && p.blend == "normal"
                        && p.kind != "image"
                        && scene.colors.get(&p.color).is_none_or(|c| c[3] == 1.)
                        && p.stops
                            .iter()
                            .all(|s| scene.colors.get(&s.color).is_none_or(|c| c[3] == 1.))
                });
            if in_place {
                self.paint_in_place_fills(n, &masks, &mut frame.targets)?;
                if n.children.is_empty() {
                    self.release_path_mask(&n.fill);
                    continue;
                }
                let targets = std::mem::take(&mut frame.targets);
                let next_frame = self.make_draw_list_frame(
                    n.children.iter(),
                    targets,
                    Some(surface_quad(&masks)?),
                    frame.depth + 1,
                    false,
                )?;
                frame.resume = DrawListResume::InPlace { node: n };
                return Ok(StepAction::Push(Box::new(next_frame)));
            }
            let has_backdrop = !frame.omit_optics
                && futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some();
            let fused_fills = self.plane_fusion()
                && !scene.float_compositing
                && n.fills.iter().any(|paint| paint.visible)
                && n.fills
                    .iter()
                    .filter(|paint| paint.visible)
                    .all(|paint| paint.blend == "normal" && paint.constant_color().is_some())
                && Self::plane_set(&masks).is_some();
            let direct_fused_layer =
                !n.passthrough && !has_backdrop && fused_fills && frame.targets.len() == 4;
            let mut layers = if direct_fused_layer {
                let mask_planes = Self::plane_set(&masks).unwrap();
                let mut planes: Option<[Surface; 4]> = None;
                for paint in n.fills.iter().filter(|paint| paint.visible) {
                    let dest = planes.unwrap_or_else(|| self.frame.blank_planes());
                    let Some(next) = self.paint_over_planes(paint, &mask_planes, dest, n.rect)?
                    else {
                        return Err("Fused paint lost its constant colour".into());
                    };
                    if let Some(prev) = planes {
                        self.frame.release(&prev);
                    }
                    planes = Some(next);
                }
                planes.unwrap().to_vec()
            } else {
                self.allocate_node_layers(n, &frame.targets)?
            };
            let coverage = if !frame.omit_optics
                && let Some(fx) = futureox_design_kernel::scene::selected_backdrop(&n.effects)
            {
                let backdrop_inputs = match (has_prior, frame.optical_prefix.as_ref()) {
                    (true, Some((_, surfaces))) => surfaces.as_slice(),
                    _ => frame.targets.as_slice(),
                };
                Some(self.draw_backdrop_effect(n, fx, backdrop_inputs, &masks, &mut layers)?)
            } else {
                None
            };
            if !direct_fused_layer {
                self.paint_node_fills(n, &masks, &mut layers)?;
            }
            let tint_depth = self.inherited_tints.len();
            let inherited_tints = self.inherited_tints.clone();
            let has_children = !n.children.is_empty();
            let own_tints = node_tints(n);
            if has_children {
                self.inherited_tints.extend(own_tints.iter());
                if !inherited_tints.is_empty() {
                    self.apply_shared_tints(&mut layers, &inherited_tints, &[])?;
                }
            }
            let state = DrawListNodeState {
                node: n,
                masks,
                coverage,
                tint_depth,
                inherited_tints,
                has_children,
            };
            if let Some(mask_id) = mask_id {
                let empties = if self.plane_fusion() && !scene.float_compositing {
                    self.frame.empty_planes(n.rect)?.to_vec()
                } else {
                    (0..4)
                        .map(|_| self.frame.empty(n.rect))
                        .collect::<Result<Vec<_>, _>>()?
                };
                let next_frame = self.make_draw_list_frame(
                    std::iter::once(mask_id),
                    empties,
                    None,
                    frame.depth + 1,
                    false,
                )?;
                frame.resume = DrawListResume::MaskTarget {
                    state: Box::new(state),
                    layers,
                    mask_id,
                };
                return Ok(StepAction::Push(Box::new(next_frame)));
            }
            if !n.children.is_empty() {
                let child_clip = n.clip.then(|| surface_quad(&state.masks)).transpose()?;
                let next_frame = self.make_draw_list_frame(
                    n.children.iter(),
                    layers,
                    child_clip,
                    frame.depth + 1,
                    false,
                )?;
                frame.resume = DrawListResume::Children {
                    state: Box::new(state),
                };
                return Ok(StepAction::Push(Box::new(next_frame)));
            }
            self.finish_draw_list_node(state, layers, &mut frame.targets, clip)?;
        }
        Ok(StepAction::Done)
    }

    #[inline(never)]
    fn try_draw_solid_batch(
        &mut self,
        first: &GpuNode,
        ids: &[&'c String],
        start_at: usize,
        fuse_noop: bool,
        targets: &[Surface],
        clip: Option<&[Surface]>,
    ) -> Result<Option<usize>, String> {
        // One ordered run of independent solid leaves becomes one
        // instanced pass. Leaves that own an opaque centre stroke add
        // a second ordered record. The frame's fixed instance budget
        // bounds the run; overflow keeps the ordinary draws.
        let scene = self.scene;
        let capacity = self.frame.instance_capacity();
        let sampled_areas = self.frame.instanced_area_batch();
        let mut instances: Vec<BatchInstance> = Vec::new();
        if !self.inherited_tints.is_empty()
            || !leaf_instances(scene, first, sampled_areas, &mut instances)?
        {
            return Ok(None);
        }
        let mut end = start_at;
        let mut batched_leaves = 1usize;
        while end < ids.len() {
            let Some(next) = scene.nodes.get(ids[end]) else {
                break;
            };
            if next.optical_prefix_next.is_some() {
                break;
            }
            if optical_batch::no_paint(next, fuse_noop) {
                end += 1;
                continue;
            }
            let before = instances.len();
            if !leaf_instances(scene, next, sampled_areas, &mut instances)? {
                instances.truncate(before);
                break;
            }
            if instances.len() > capacity {
                instances.truncate(before);
                break;
            }
            batched_leaves += 1;
            end += 1;
        }
        if batched_leaves >= 2 && instances.len() <= capacity {
            self.batch(&instances, targets, clip)?;
            return Ok(Some(end));
        }
        Ok(None)
    }

    #[inline(never)]
    fn draw_single_solid_leaf(
        &mut self,
        n: &GpuNode,
        targets: &[Surface],
        clip: Option<&[Surface]>,
    ) -> Result<(), String> {
        // Coherent paint is already quantized before source-over. A
        // single translucent paint needs no isolated temporary layer.
        for i in 0..4 {
            let mask = self.mask(&n.fill, i)?;
            let image = if n.fills[0].kind == "image" {
                *self
                    .images
                    .get(&self.base_variant(n.fills[0].image.as_deref().unwrap_or(""))?)
                    .ok_or("Missing image")?
            } else {
                mask
            };
            let mut inputs = vec![mask, image];
            if let Some(c) = clip {
                inputs.push(c[i]);
            }
            let mut u = parameters(targets[i].rect, &inputs);
            self.configure_paint(&mut u, n, &n.fills[0], i)?;
            u[16..20].copy_from_slice(&[16., 0., 1., f32::from(clip.is_some())]);
            self.frame.draw(targets[i], u, &inputs, true, None)?;
        }
        self.release_path_mask(&n.fill);
        Ok(())
    }

    #[inline(never)]
    fn draw_direct_partial_gradient(
        &mut self,
        n: &GpuNode,
        targets: &mut Vec<Surface>,
        clip: Option<&[Surface]>,
    ) -> Result<(), String> {
        let paint = &n.fills[0];
        let leaf_masks = self.mask_planes(&n.fill)?;
        let (coverage_masks, owned_combined) = if let Some(parent) = clip {
            if let Some(parent_planes) = Self::plane_set(parent) {
                let combined = self.combine_planes(leaf_masks, parent_planes, n.rect, false)?;
                (combined, Some(combined))
            } else {
                let combined = [
                    self.combine(leaf_masks[0], parent[0], n.rect, false)?,
                    self.combine(leaf_masks[1], parent[1], n.rect, false)?,
                    self.combine(leaf_masks[2], parent[2], n.rect, false)?,
                    self.combine(leaf_masks[3], parent[3], n.rect, false)?,
                ];
                (combined, Some(combined))
            }
        } else {
            (leaf_masks, None)
        };
        if self.plane_fusion()
            && paint.constant_color().is_some()
            && let Some(planes) = Self::plane_set(targets)
        {
            if let Some(next) =
                self.paint_over_planes(paint, &coverage_masks, planes, planes[0].rect)?
            {
                self.frame.release(&planes);
                *targets = next.to_vec();
            } else {
                for i in 0..4 {
                    targets[i] = self.paint_over(n, paint, coverage_masks[i], targets[i], i)?;
                }
            }
        } else {
            for i in 0..4 {
                targets[i] = self.paint_over(n, paint, coverage_masks[i], targets[i], i)?;
            }
        }
        if let Some(extra) = owned_combined {
            self.frame.release(&extra);
        }
        self.release_path_mask(&n.fill);
        Ok(())
    }

    #[inline(never)]
    fn draw_isolated_gradient_group(
        &mut self,
        n: &GpuNode,
        targets: &mut [Surface],
        clip: Option<&[Surface]>,
    ) -> Result<(), String> {
        let opacity = n.opacity as f32;
        let clip_group = n.clip;
        let child = &self.scene.nodes[n.children[0].as_str()];
        let child_rect = child.rect;
        for i in 0..4 {
            let child_mask = self.mask(&child.fill, i)?;
            let mut coverage = child_mask;
            let mut owned = None;
            if clip_group {
                let group_mask = self.mask(&n.fill, i)?;
                let next = self.combine(coverage, group_mask, child_rect, false)?;
                owned = Some(next);
                coverage = next;
            }
            if let Some(parent) = clip {
                let next = self.combine(coverage, parent[i], child_rect, false)?;
                if let Some(previous) = owned.take() {
                    self.frame.release(&[previous]);
                }
                owned = Some(next);
                coverage = next;
            }
            targets[i] =
                self.paint_over_opacity(child, &child.fills[0], coverage, targets[i], i, opacity)?;
            if let Some(extra) = owned {
                self.frame.release(&[extra]);
            }
        }
        self.release_path_mask(&child.fill);
        if clip_group {
            self.release_path_mask(&n.fill);
        }
        Ok(())
    }

    #[inline(never)]
    fn paint_in_place_fills(
        &mut self,
        n: &GpuNode,
        masks: &[Surface],
        targets: &mut Vec<Surface>,
    ) -> Result<(), String> {
        let fused_in_place = self.plane_fusion()
            && !self.scene.float_compositing
            && n.fills
                .iter()
                .all(|p| p.blend == "normal" && p.constant_color().is_some())
            && Self::plane_set(targets).is_some()
            && Self::plane_set(masks).is_some();
        if fused_in_place {
            let mut planes = Self::plane_set(targets).unwrap();
            let mask_planes = Self::plane_set(masks).unwrap();
            for paint in &n.fills {
                let Some(next) =
                    self.paint_over_planes(paint, &mask_planes, planes, planes[0].rect)?
                else {
                    return Err("Fused paint lost its constant colour".into());
                };
                self.frame.release(&planes);
                planes = next;
            }
            *targets = planes.to_vec();
        } else {
            for i in 0..4 {
                for p in &n.fills {
                    targets[i] = self.paint_over(n, p, masks[i], targets[i], i)?;
                }
            }
        }
        Ok(())
    }

    #[inline(never)]
    fn allocate_node_layers(
        &mut self,
        n: &GpuNode,
        targets: &[Surface],
    ) -> Result<Vec<Surface>, String> {
        if self.plane_fusion() && !self.scene.float_compositing && targets.len() == 4 {
            if n.passthrough {
                match Self::plane_set(targets) {
                    Some(planes) => Ok(self.frame.copy_planes(planes, n.rect)?.to_vec()),
                    None => targets
                        .iter()
                        .map(|s| self.copy(*s, n.rect))
                        .collect::<Result<Vec<_>, _>>(),
                }
            } else {
                Ok(self.frame.empty_planes(n.rect)?.to_vec())
            }
        } else {
            targets
                .iter()
                .map(|s| {
                    if n.passthrough {
                        self.copy(*s, n.rect)
                    } else {
                        self.frame.empty(n.rect)
                    }
                })
                .collect::<Result<Vec<_>, _>>()
        }
    }

    #[inline(never)]
    fn allocate_masked_content(
        &mut self,
        n: &GpuNode,
        layers: &[Surface],
    ) -> Result<Vec<Surface>, String> {
        if self.plane_fusion() && !self.scene.float_compositing && layers.len() == 4 {
            if n.passthrough {
                match Self::plane_set(layers) {
                    Some(planes) => Ok(self.frame.copy_planes(planes, n.rect)?.to_vec()),
                    None => layers
                        .iter()
                        .map(|s| self.copy(*s, n.rect))
                        .collect::<Result<Vec<_>, _>>(),
                }
            } else {
                Ok(self.frame.empty_planes(n.rect)?.to_vec())
            }
        } else {
            layers
                .iter()
                .map(|s| {
                    if n.passthrough {
                        self.copy(*s, n.rect)
                    } else {
                        self.frame.empty(n.rect)
                    }
                })
                .collect::<Result<Vec<_>, _>>()
        }
    }

    #[inline(never)]
    fn draw_backdrop_effect(
        &mut self,
        n: &GpuNode,
        fx: &futureox_design_kernel::scene::Effect,
        inputs: &[Surface],
        masks: &[Surface],
        layers: &mut [Surface],
    ) -> Result<Vec<Surface>, String> {
        let cropped = fx.kind == "background-blur";
        let b = n.backdrop_box;
        let frost = n
            .glass_shape
            .as_ref()
            .and_then(|_| fx.sketch_frost_aperture(n.matrix, b));
        let capture = if cropped {
            Rect::new(b[0] as i32, b[1] as i32, b[2] as u32, b[3] as u32)
        } else {
            frost.unwrap_or(n.rect)
        };
        // The first sample past a fractional rectangle edge can still
        // lie inside the backing data. A second column restores the
        // ordinary clamp for every subsequent tap of the tent.
        let right = b[0] + f64::from(capture.w);
        let edge = right.floor();
        let trailing = cropped
            && !fx.sketch_backdrop
            && fx.gradient_blur.is_none()
            && fx.backdrop_radius() > 0.
            && !self.scene.float_compositing
            && n.export_backdrop_right == Some(right)
            && edge > right - 0.5
            && edge < right
            && edge > f64::from(inputs[0].rect.x)
            && edge < f64::from(inputs[0].rect.right());
        let storage = if trailing {
            Rect {
                w: capture.w + 2,
                ..capture
            }
        } else {
            capture
        };
        let mut background = self.frame.acquire(storage)?;
        let mut u = parameters(storage, inputs);
        u[16] = 26.;
        if cropped {
            u[0] = b[0] as f32;
            u[1] = b[1] as f32;
        }
        if n.capture_replay.is_none() {
            Self::backdrop_capture_uniforms(n, false, &mut u);
            self.frame.draw(background, u, inputs, false, None)?;
            if trailing {
                for (i, origin) in [edge - 0.5 - f64::from(capture.w), b[0] - 2.]
                    .into_iter()
                    .enumerate()
                {
                    let col = Rect::new(capture.right() + i as i32, capture.y, 1, capture.h);
                    u[0] = origin as f32;
                    self.frame
                        .draw_region(background, u, inputs, false, None, Some(col))?;
                }
            }
        }
        // The integer Rect cannot carry a fractional origin; compensate
        // all subsequent pass parameters using the dedicated phase path.
        // Apply `backdrop_color_controls` BEFORE non-rect JFA `materialGlass`
        // so refraction samples color-adjusted pixels and white specular
        // highlights are never tinted (#5149).
        if n.capture_replay.is_none() {
            background = self.backdrop_blur(background, n, fx, cropped, b)?;
            let adjusted = self.backdrop_color_controls(background, fx)?;
            if adjusted.id != background.id {
                self.frame.release(&[background]);
            }
            background = adjusted;
            if !cropped
                && fx.kind == "glass"
                && (n.glass_shape.is_none() || fx.evaluated_glass().is_none())
            {
                background = self.backdrop_jfa_glass(background, n, fx)?;
            }
        }
        for i in 0..4 {
            let optical = if n.glass_shape.is_some() && fx.evaluated_glass().is_some() {
                Some(self.glass(background, masks[i], n, fx, true, Some(i))?)
            } else {
                None
            };
            let filled = self.compose(
                optical.unwrap_or(background),
                layers[i],
                "normal",
                1.,
                Some(masks[i]),
            )?;
            if let Some(optical) = optical {
                self.frame.release(&[optical]);
            }
            self.frame.release(&[layers[i]]);
            layers[i] = filled;
        }
        self.frame.release(&[background]);
        if self.plane_fusion() && !self.scene.float_compositing {
            match Self::plane_set(masks) {
                Some(planes) => Ok(self.frame.copy_planes(planes, n.rect)?.to_vec()),
                None => masks
                    .iter()
                    .map(|m| self.copy(*m, n.rect))
                    .collect::<Result<Vec<_>, _>>(),
            }
        } else {
            masks
                .iter()
                .map(|m| self.copy(*m, n.rect))
                .collect::<Result<Vec<_>, _>>()
        }
    }

    #[inline(never)]
    fn paint_node_fills(
        &mut self,
        n: &GpuNode,
        masks: &[Surface],
        layers: &mut Vec<Surface>,
    ) -> Result<(), String> {
        let mut visible_fills = n.fills.iter().filter(|paint| paint.visible).peekable();
        let fused_fills = self.plane_fusion()
            && !self.scene.float_compositing
            && visible_fills.peek().is_some()
            && n.fills
                .iter()
                .filter(|paint| paint.visible)
                .all(|paint| paint.blend == "normal" && paint.constant_color().is_some())
            && Self::plane_set(layers).is_some()
            && Self::plane_set(masks).is_some();
        if fused_fills {
            // The same paints, in the same order, on all four planes: each
            // plane's chain is independent, so a single MRT draw per paint
            // reproduces every per-plane sequence byte for byte.
            let mut planes = Self::plane_set(layers).unwrap();
            let mask_planes = Self::plane_set(masks).unwrap();
            for paint in visible_fills {
                let Some(next) =
                    self.paint_over_planes(paint, &mask_planes, planes, planes[0].rect)?
                else {
                    return Err("Fused paint lost its constant colour".into());
                };
                self.frame.release(&planes);
                planes = next;
            }
            *layers = planes.to_vec();
        } else {
            for i in 0..4 {
                for paint in &n.fills {
                    if !paint.visible {
                        continue;
                    }
                    layers[i] = self.paint_over(n, paint, masks[i], layers[i], i)?;
                }
            }
        }
        Ok(())
    }

    #[inline(never)]
    fn apply_shared_tints(
        &mut self,
        layers: &mut [Surface],
        inherited: &[&GpuPaint],
        own: &[GpuPaint],
    ) -> Result<(), String> {
        let mut shared = HashMap::new();
        for layer in layers {
            let old = *layer;
            let next = if let Some(cached) = shared.get(&old.id) {
                *cached
            } else {
                let tinted = self.apply_tint_list(old, inherited.iter().copied())?;
                let out = if own.is_empty() {
                    tinted
                } else {
                    self.apply_tint_list(tinted, own)?
                };
                shared.insert(old.id, out);
                out
            };
            *layer = next;
        }
        Ok(())
    }

    #[inline(never)]
    fn combine_masked_content(
        &mut self,
        n: &GpuNode,
        mut layers: Vec<Surface>,
        content: Vec<Surface>,
        mask_targets: Vec<Surface>,
    ) -> Result<Vec<Surface>, String> {
        let fused_combine = self.plane_fusion()
            && !self.scene.float_compositing
            && Self::plane_set(&content).is_some()
            && Self::plane_set(&layers).is_some()
            && Self::plane_set(&mask_targets).is_some();
        if fused_combine {
            let content_planes = Self::plane_set(&content).unwrap();
            let mask_planes = Self::plane_set(&mask_targets).unwrap();
            let current = Self::plane_set(&layers).unwrap();
            let combined = if n.passthrough {
                self.interpolate_planes(content_planes, current, 1., Some(mask_planes))?
            } else {
                self.compose_planes(content_planes, current, "normal", 1., Some(mask_planes))?
            };
            for i in 0..4 {
                if combined[i].id != current[i].id {
                    self.frame.release(&[current[i]]);
                }
            }
            layers = combined.to_vec();
        } else {
            for i in 0..4 {
                let combined = if n.passthrough {
                    self.interpolate(content[i], layers[i], 1., Some(mask_targets[i]))?
                } else {
                    self.compose(content[i], layers[i], "normal", 1., Some(mask_targets[i]))?
                };
                if combined.id != layers[i].id {
                    self.frame.release(&[layers[i]]);
                }
                layers[i] = combined;
            }
        }
        self.frame.release(&content);
        self.frame.release(&mask_targets);
        Ok(layers)
    }

    #[inline(never)]
    fn finish_draw_list_node(
        &mut self,
        state: DrawListNodeState<'c>,
        mut layers: Vec<Surface>,
        targets: &mut Vec<Surface>,
        clip: Option<&[Surface]>,
    ) -> Result<(), String> {
        let DrawListNodeState {
            node: n,
            masks,
            mut coverage,
            tint_depth,
            inherited_tints,
            has_children,
        } = state;
        for stroke in &n.strokes {
            let raw = self.mask_planes(&stroke.path)?;
            let (stroke_masks, owned_combined) = if stroke.align != "center" {
                let fill_masks = [masks[0], masks[1], masks[2], masks[3]];
                let combined =
                    self.combine_planes(raw, fill_masks, n.rect, stroke.align == "outside")?;
                (combined, Some(combined))
            } else {
                (raw, None)
            };
            let fused_stroke = self.plane_fusion()
                && !self.scene.float_compositing
                && stroke.paint.blend == "normal"
                && stroke.paint.constant_color().is_some()
                && Self::plane_set(&layers).is_some();
            if fused_stroke {
                let planes = Self::plane_set(&layers).unwrap();
                let Some(next) = self.paint_over_planes(
                    &stroke.paint,
                    &stroke_masks,
                    planes,
                    planes[0].rect,
                )?
                else {
                    return Err("Fused stroke paint lost its constant colour".into());
                };
                self.frame.release(&planes);
                layers = next.to_vec();
            } else {
                for i in 0..4 {
                    layers[i] =
                        self.paint_over(n, &stroke.paint, stroke_masks[i], layers[i], i)?;
                }
            }
            if let Some(combined) = owned_combined {
                self.frame.release(&combined);
            }
            self.release_path_mask(&stroke.path);
        }
        let own_tints = node_tints(n);
        if !has_children && (!inherited_tints.is_empty() || !own_tints.is_empty()) {
            self.apply_shared_tints(&mut layers, &inherited_tints, own_tints)?;
        }
        self.inherited_tints.truncate(tint_depth);
        let (layers, under_shadows) = self.effects(n, layers, &mut coverage)?;
        for (shadow_planes, shadow_blend) in under_shadows.into_iter().rev() {
            for i in 0..4 {
                let old = targets[i];
                let mask = clip.map(|c| c[i]);
                targets[i] = if shadow_blend == "normal" && n.opacity < 1. {
                    self.replace_region(29., shadow_planes[i], old, n.opacity, mask)?
                } else {
                    self.merge(shadow_planes[i], old, &shadow_blend, n.opacity, mask)?
                };
                if targets[i].id != old.id {
                    self.frame.release(&[old]);
                }
            }
            self.frame.release(&shadow_planes);
        }
        let fused_merge = self.plane_fusion()
            && !self.scene.float_compositing
            && coverage.is_none()
            && Self::plane_set(targets).is_some()
            && Self::plane_set(&layers).is_some()
            && clip.is_none_or(|c| Self::plane_set(c).is_some());
        let merged = if fused_merge {
            let current = Self::plane_set(targets).unwrap();
            let source = Self::plane_set(&layers).unwrap();
            let clip_planes = clip.and_then(Self::plane_set);
            if n.passthrough {
                Some(self.interpolate_planes(source, current, n.opacity, clip_planes)?)
            } else if n.blend == "normal" && n.opacity < 1. {
                Some(self.replace_region_planes(29., source, current, n.opacity, clip_planes)?)
            } else {
                self.merge_planes(source, current, &n.blend, n.opacity, clip_planes)?
            }
        } else {
            None
        };
        if let Some(next) = merged {
            for i in 0..4 {
                if next[i].id != targets[i].id {
                    self.frame.release(&[targets[i]]);
                }
            }
            *targets = next.to_vec();
        } else {
            for i in 0..4 {
                let old = targets[i];
                let mask = clip.map(|c| c[i]);
                targets[i] = if n.passthrough {
                    self.interpolate(layers[i], old, n.opacity, mask)?
                } else if let Some(coverage) = &coverage {
                    self.replace_backdrop(layers[i], old, n, mask, (coverage[i], true))?
                } else if n.blend == "normal" && n.opacity < 1. {
                    self.replace_region(29., layers[i], old, n.opacity, mask)?
                } else {
                    self.merge(layers[i], old, &n.blend, n.opacity, mask)?
                };
                if targets[i].id != old.id {
                    self.frame.release(&[old]);
                }
            }
        }
        self.frame.release(&layers);
        if let Some(coverage) = coverage {
            self.frame.release(&coverage);
        }
        self.release_path_mask(&n.fill);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::{Engine, RenderOptions};
    use serde_json::{Map, Value, json};

    fn passthrough_chain_scene(depth: usize) -> futureox_design_kernel::gpu::GpuScene {
        let mut nodes = Map::new();
        for level in 0..depth {
            let id = format!("g{level}");
            let child = if level + 1 == depth {
                "leaf".to_string()
            } else {
                format!("g{}", level + 1)
            };
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": "group",
                    "width": 32,
                    "height": 32,
                    "blend": "pass-through",
                    "children": [child]
                }),
            );
        }
        nodes.insert(
            "leaf".into(),
            json!({
                "id": "leaf",
                "kind": "rectangle",
                "width": 16,
                "height": 16,
                "fills": [{"kind": "solid", "color": "#336699"}]
            }),
        );
        let doc = json!({
            "schemaVersion": 1,
            "id": "d",
            "name": "chain",
            "pages": [{"id": "p", "name": "p", "children": ["g0"], "background": "#ffffff"}],
            "nodes": Value::Object(nodes)
        });
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 32, "height": 32, "transparent": true,
            "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.compile_gpu(&opts).unwrap()
    }

    #[test]
    fn draw_list_heap_frames_stay_compact_and_enforce_depth_guards_on_2mib_stack() {
        // Compile the depth-64 GpuScene on a setup thread, then exercise
        // `build_draw_list_frame` inside a strict 2 MiB worker stack (matching
        // `design-render` receiving a compiled GpuScene on a 2 MiB thread).
        let mut scene = std::thread::Builder::new()
            .name("draw-list-setup".into())
            .stack_size(16 * 1024 * 1024)
            .spawn(|| passthrough_chain_scene(64))
            .expect("spawn setup thread")
            .join()
            .expect("setup thread panicked");
        let handle = std::thread::Builder::new()
            .name("draw-list-2mib-unit".into())
            .stack_size(2 * 1024 * 1024)
            .spawn(move || {
                assert!(
                    std::mem::size_of::<DrawListFrame<'_>>() <= 384,
                    "DrawListFrame grew unexpectedly: {} bytes",
                    std::mem::size_of::<DrawListFrame<'_>>()
                );
                assert!(
                    std::mem::size_of::<DrawListResume<'_>>() <= 128,
                    "DrawListResume grew unexpectedly: {} bytes",
                    std::mem::size_of::<DrawListResume<'_>>()
                );

                // Depth 64 passthrough chain flattens cleanly without stack growth.
                let frame =
                    build_draw_list_frame(&scene, scene.roots.iter(), Vec::new(), None, 0, false)
                        .expect("depth 64 passthrough chain must succeed");
                assert_eq!(frame.expanded.len(), 1);
                assert_eq!(frame.expanded[0].as_str(), "leaf");

                // Explicit depth == 64 is accepted; depth == 65 hits the guard cleanly.
                let leaf_id = "leaf".to_string();
                assert!(
                    build_draw_list_frame(&scene, [&leaf_id], Vec::new(), None, 64, false).is_ok()
                );
                let err =
                    match build_draw_list_frame(&scene, [&leaf_id], Vec::new(), None, 65, false) {
                        Ok(_) => panic!("depth 65 must fail"),
                        Err(e) => e,
                    };
                assert!(err.contains("Native GPU scene nesting exceeds 64"), "{err}");

                // Passthrough chain deeper than 64 fails closed with work-budget error.
                let mut extra = scene.nodes["g0"].clone();
                extra.id = "g_extra".into();
                extra.children = vec!["g0".into()];
                scene.nodes.insert("g_extra".into(), extra);
                scene.roots = vec!["g_extra".into()];
                let err = match build_draw_list_frame(
                    &scene,
                    scene.roots.iter(),
                    Vec::new(),
                    None,
                    0,
                    false,
                ) {
                    Ok(_) => panic!("depth 65 passthrough chain must fail"),
                    Err(e) => e,
                };
                assert!(err.contains("nesting exceeds"), "{err}");
            })
            .expect("spawn 2 MiB thread");
        handle.join().expect("2 MiB thread panicked");
    }
}
