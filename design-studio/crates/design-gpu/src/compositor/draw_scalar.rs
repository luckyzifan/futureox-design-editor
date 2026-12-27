//! Explicit heap-stack implementation of `Compositor::draw_scalar` / `scalar_node`.
//!
//! Keeps scalar (non-coherent) scene traversal O(1) on the native call stack
//! across arbitrary nesting depths up to the `depth > 64` guard.

use super::{
    Compositor, ScalarLayer, blend, configure_noise_uniforms, node_tints, rgb, scalar_leaf_instance,
};
use crate::device::{Surface, parameters};
use crate::shadow_optics::{casts_glass_shadow_silhouette, geometric_shadow};
use futureox_design_kernel::{
    gpu::{GpuNode, GpuPaint},
    math::Rect,
    scene::{Effect, effect_paint_offset, has_blended_outer_shadow},
};

struct ScalarListFrame<'c> {
    ids: Vec<&'c String>,
    at: usize,
    target: Surface,
    clip: Option<Surface>,
    depth: usize,
    pending_node: Option<&'c GpuNode>,
}

enum ScalarNodePhase<'c> {
    WaitMaskNode {
        empty: Surface,
        mask_node: &'c GpuNode,
    },
    WaitMaskedContent,
    WaitChildren,
}

struct ScalarNodeFrame<'c> {
    node: &'c GpuNode,
    layer: Surface,
    fill: Surface,
    clip: Option<Surface>,
    mask_id: Option<&'c String>,
    mask_surface: Option<Surface>,
    has_backdrop: bool,
    tint_depth: usize,
    inherited_tints: Vec<&'c GpuPaint>,
    has_children: bool,
    depth: usize,
    phase: ScalarNodePhase<'c>,
}

enum ScalarFrame<'c> {
    List(ScalarListFrame<'c>),
    Node(Box<ScalarNodeFrame<'c>>),
}

enum ScalarReturn {
    List(Surface),
    Node(ScalarLayer),
}

enum ScalarEnter<'c> {
    Push(ScalarFrame<'c>),
    Done(ScalarLayer),
}

impl<'c> Compositor<'_, '_, 'c> {
    pub(super) fn draw_scalar(
        &mut self,
        ids: &'c [String],
        target: Surface,
        clip: Option<Surface>,
        depth: usize,
    ) -> Result<Surface, String> {
        if depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        let mut stack: Vec<ScalarFrame<'c>> = vec![ScalarFrame::List(ScalarListFrame {
            ids: ids.iter().collect(),
            at: 0,
            target,
            clip,
            depth,
            pending_node: None,
        })];
        let mut returned: Option<ScalarReturn> = None;

        loop {
            if let Some(value) = returned.take() {
                let Some(top) = stack.last_mut() else {
                    return match value {
                        ScalarReturn::List(surface) => Ok(surface),
                        ScalarReturn::Node(_) => {
                            Err("Unexpected scalar node return at root".into())
                        }
                    };
                };
                match (top, value) {
                    (ScalarFrame::List(list), ScalarReturn::Node(layer)) => {
                        let n = list
                            .pending_node
                            .take()
                            .ok_or_else(|| "Missing pending scalar node".to_string())?;
                        list.target =
                            self.merge_scalar_node_result(n, layer, list.target, list.clip)?;
                    }
                    (ScalarFrame::Node(node_frame), ScalarReturn::Node(mask_layer)) => {
                        let (empty, mask_node) = match node_frame.phase {
                            ScalarNodePhase::WaitMaskNode { empty, mask_node } => {
                                (empty, mask_node)
                            }
                            _ => return Err("Unexpected scalar mask return phase".into()),
                        };
                        let masked = self.finalize_scalar_mask(
                            node_frame.mask_id,
                            mask_node,
                            empty,
                            mask_layer,
                        )?;
                        node_frame.mask_surface = Some(masked);
                        if let Some(child_list) = self.start_scalar_masked_content(node_frame)? {
                            stack.push(ScalarFrame::List(child_list));
                            continue;
                        }
                        let Some(ScalarFrame::Node(done_frame)) = stack.pop() else {
                            return Err("Scalar frame stack mismatch".into());
                        };
                        returned = Some(ScalarReturn::Node(self.finish_scalar_node(*done_frame)?));
                        continue;
                    }
                    (ScalarFrame::Node(node_frame), ScalarReturn::List(content_or_layer)) => {
                        match node_frame.phase {
                            ScalarNodePhase::WaitMaskedContent => {
                                let combined = if node_frame.node.passthrough {
                                    self.interpolate(
                                        content_or_layer,
                                        node_frame.layer,
                                        1.,
                                        node_frame.mask_surface,
                                    )?
                                } else {
                                    self.compose(
                                        content_or_layer,
                                        node_frame.layer,
                                        "normal",
                                        1.,
                                        node_frame.mask_surface,
                                    )?
                                };
                                self.frame.release(&[content_or_layer]);
                                if combined.id != node_frame.layer.id {
                                    self.frame.release(&[node_frame.layer]);
                                }
                                node_frame.layer = combined;
                            }
                            ScalarNodePhase::WaitChildren => {
                                node_frame.layer = content_or_layer;
                            }
                            ScalarNodePhase::WaitMaskNode { .. } => {
                                return Err(
                                    "Unexpected scalar list return while awaiting mask".into()
                                );
                            }
                        }
                        let Some(ScalarFrame::Node(done_frame)) = stack.pop() else {
                            return Err("Scalar frame stack mismatch".into());
                        };
                        returned = Some(ScalarReturn::Node(self.finish_scalar_node(*done_frame)?));
                        continue;
                    }
                    (ScalarFrame::List(_), ScalarReturn::List(_)) => {
                        return Err("Unexpected scalar list return into list frame".into());
                    }
                }
            }

            let step = match stack
                .last_mut()
                .ok_or_else(|| "Compositor draw_scalar stack underflow".to_string())?
            {
                ScalarFrame::List(list) => self.step_scalar_list(list)?,
                ScalarFrame::Node(_) => {
                    return Err("Unresumed scalar node frame on top of stack".into());
                }
            };
            match step {
                Some(next_node) => {
                    let (depth, backdrop) = match stack.last() {
                        Some(ScalarFrame::List(list)) => (list.depth, list.target),
                        _ => return Err("Scalar list frame missing".into()),
                    };
                    match self.enter_scalar_node(next_node, backdrop, depth)? {
                        ScalarEnter::Push(frame) => {
                            if let ScalarFrame::Node(node_frame) = frame {
                                let child = match &node_frame.phase {
                                    ScalarNodePhase::WaitMaskNode { empty, mask_node } => {
                                        let mask_node = *mask_node;
                                        let empty = *empty;
                                        let next_depth = node_frame.depth + 1;
                                        stack.push(ScalarFrame::Node(node_frame));
                                        self.push_scalar_node_chain(
                                            &mut stack, mask_node, empty, next_depth,
                                        )?
                                    }
                                    ScalarNodePhase::WaitMaskedContent => {
                                        let mut node_frame = node_frame;
                                        let child =
                                            self.start_scalar_masked_content(&mut node_frame)?;
                                        match child {
                                            Some(list) => {
                                                stack.push(ScalarFrame::Node(node_frame));
                                                stack.push(ScalarFrame::List(list));
                                                None
                                            }
                                            None => Some(self.finish_scalar_node(*node_frame)?),
                                        }
                                    }
                                    ScalarNodePhase::WaitChildren => {
                                        let next_depth = node_frame.depth + 1;
                                        if next_depth > 64 {
                                            return Err(
                                                "Native GPU scene nesting exceeds 64".into()
                                            );
                                        }
                                        let child_list = ScalarListFrame {
                                            ids: node_frame.node.children.iter().collect(),
                                            at: 0,
                                            target: node_frame.layer,
                                            clip: node_frame.clip,
                                            depth: next_depth,
                                            pending_node: None,
                                        };
                                        stack.push(ScalarFrame::Node(node_frame));
                                        stack.push(ScalarFrame::List(child_list));
                                        None
                                    }
                                };
                                if let Some(done) = child {
                                    returned = Some(ScalarReturn::Node(done));
                                }
                            } else {
                                stack.push(frame);
                            }
                        }
                        ScalarEnter::Done(layer) => {
                            returned = Some(ScalarReturn::Node(layer));
                        }
                    }
                }
                None => {
                    let Some(ScalarFrame::List(done)) = stack.pop() else {
                        return Err("Scalar list frame mismatch".into());
                    };
                    returned = Some(ScalarReturn::List(done.target));
                }
            }
        }
    }

    fn push_scalar_node_chain(
        &mut self,
        stack: &mut Vec<ScalarFrame<'c>>,
        mut node: &'c GpuNode,
        mut backdrop: Surface,
        mut depth: usize,
    ) -> Result<Option<ScalarLayer>, String> {
        loop {
            match self.enter_scalar_node(node, backdrop, depth)? {
                ScalarEnter::Done(layer) => return Ok(Some(layer)),
                ScalarEnter::Push(ScalarFrame::Node(mut node_frame)) => match node_frame.phase {
                    ScalarNodePhase::WaitMaskNode { empty, mask_node } => {
                        let next_depth = node_frame.depth + 1;
                        stack.push(ScalarFrame::Node(node_frame));
                        node = mask_node;
                        backdrop = empty;
                        depth = next_depth;
                    }
                    ScalarNodePhase::WaitMaskedContent => {
                        if let Some(child_list) =
                            self.start_scalar_masked_content(&mut node_frame)?
                        {
                            stack.push(ScalarFrame::Node(node_frame));
                            stack.push(ScalarFrame::List(child_list));
                            return Ok(None);
                        }
                        return Ok(Some(self.finish_scalar_node(*node_frame)?));
                    }
                    ScalarNodePhase::WaitChildren => {
                        let next_depth = node_frame.depth + 1;
                        if next_depth > 64 {
                            return Err("Native GPU scene nesting exceeds 64".into());
                        }
                        let child_list = ScalarListFrame {
                            ids: node_frame.node.children.iter().collect(),
                            at: 0,
                            target: node_frame.layer,
                            clip: node_frame.clip,
                            depth: next_depth,
                            pending_node: None,
                        };
                        stack.push(ScalarFrame::Node(node_frame));
                        stack.push(ScalarFrame::List(child_list));
                        return Ok(None);
                    }
                },
                ScalarEnter::Push(ScalarFrame::List(_)) => {
                    return Err("Unexpected list frame while entering scalar node".into());
                }
            }
        }
    }

    fn step_scalar_list(
        &mut self,
        list: &mut ScalarListFrame<'c>,
    ) -> Result<Option<&'c GpuNode>, String> {
        let scene = self.scene;
        while list.at < list.ids.len() {
            let id = list.ids[list.at];
            list.at += 1;
            let Some(n) = scene.nodes.get(id) else {
                continue;
            };
            if n.opacity <= 0. {
                continue;
            }
            if list.clip.is_none() && self.inherited_tints.is_empty() {
                let capacity = self.frame.instance_capacity();
                if capacity > 0
                    && let Some(first) = scalar_leaf_instance(scene, n)?
                {
                    let mut instances = vec![first];
                    let mut end = list.at;
                    while end < list.ids.len() && instances.len() < capacity {
                        let Some(next) = scene.nodes.get(list.ids[end]) else {
                            break;
                        };
                        if next.opacity <= 0. {
                            end += 1;
                            continue;
                        }
                        let Some(inst) = scalar_leaf_instance(scene, next)? else {
                            break;
                        };
                        instances.push(inst);
                        end += 1;
                    }
                    self.batch_scalar(&instances, list.target)?;
                    list.at = end;
                    continue;
                }
            }
            if !scene.float_compositing
                && self.inherited_tints.is_empty()
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.blend == "normal"
                && n.opacity == 1.
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].blend == "normal"
                && n.fills[0].stops.len() <= 32
            {
                self.draw_scalar_simple_leaf(n, list.target, list.clip)?;
                continue;
            }
            list.pending_node = Some(n);
            return Ok(Some(n));
        }
        Ok(None)
    }

    #[inline(never)]
    fn draw_scalar_simple_leaf(
        &mut self,
        n: &GpuNode,
        target: Surface,
        clip: Option<Surface>,
    ) -> Result<(), String> {
        let p = &n.fills[0];
        let mask = self.mask(&n.fill, 4)?;
        let image = if p.kind == "image" {
            *self
                .images
                .get(&self.base_variant(p.image.as_deref().unwrap_or(""))?)
                .ok_or("Missing image")?
        } else {
            mask
        };
        let mut inputs = vec![mask, image];
        inputs.extend(clip);
        let mut u = parameters(target.rect, &inputs);
        self.configure_paint(&mut u, n, p, 4)?;
        u[16..20].copy_from_slice(&[16., 0., n.opacity as f32, f32::from(clip.is_some())]);
        self.frame.draw(target, u, &inputs, true, None)?;
        self.release_path_mask(&n.fill);
        Ok(())
    }

    #[inline(never)]
    fn merge_scalar_node_result(
        &mut self,
        n: &GpuNode,
        (source, under_shadows, coverage): ScalarLayer,
        mut target: Surface,
        clip: Option<Surface>,
    ) -> Result<Surface, String> {
        for (shadow, shadow_blend) in under_shadows.into_iter().rev() {
            let next_target = self.merge(shadow, target, &shadow_blend, n.opacity, clip)?;
            if next_target.id != target.id {
                self.frame.release(&[target]);
            }
            self.frame.release(&[shadow]);
            target = next_target;
        }
        let next = if n.passthrough {
            self.interpolate(source, target, n.opacity, clip)?
        } else if let Some(coverage) = coverage {
            self.replace_backdrop(source, target, n, clip, coverage)?
        } else {
            self.merge(source, target, &n.blend, n.opacity, clip)?
        };
        if next.id != target.id {
            self.frame.release(&[target]);
        }
        self.frame.release(&[source]);
        self.release_path_mask(&n.fill);
        Ok(next)
    }

    fn enter_scalar_node(
        &mut self,
        n: &'c GpuNode,
        backdrop: Surface,
        depth: usize,
    ) -> Result<ScalarEnter<'c>, String> {
        if depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        let fill = self.mask(&n.fill, 4)?;
        let tint_depth = self.inherited_tints.len();
        let inherited_tints = self.inherited_tints.clone();
        let has_children = !n.children.is_empty();
        let own_tints = node_tints(n);
        if has_children {
            self.inherited_tints.extend(own_tints.iter());
        }
        let backdrop_effect = futureox_design_kernel::scene::selected_backdrop(&n.effects);
        let mut layer_opt: Option<Surface> = if n.passthrough {
            Some(self.copy(backdrop, n.rect)?)
        } else if backdrop_effect.is_some() {
            Some(self.frame.empty(n.rect)?)
        } else {
            None
        };
        if let Some(fx) = backdrop_effect {
            let layer = layer_opt.unwrap();
            layer_opt = Some(self.apply_scalar_backdrop(n, fx, backdrop, fill, layer)?);
        }
        for p in &n.fills {
            if !p.visible {
                continue;
            }
            let painted = self.paint(n, p, fill, 4)?;
            if layer_opt.is_none()
                && p.blend == "normal"
                && self.scene.color_management.is_none()
                && painted.rect == n.rect
            {
                // First normal fill onto an empty transparent layer: `over(0, painted, 0)`
                // is a 0-ULP identity, avoiding both the clear pass and the copy-compose pass.
                layer_opt = Some(painted);
            } else {
                let dst = match layer_opt {
                    Some(existing) => existing,
                    None => self.frame.empty(n.rect)?,
                };
                layer_opt = Some(self.merge(painted, dst, &p.blend, 1., None)?);
                self.frame.release(&[painted]);
            }
        }
        let mut layer = match layer_opt {
            Some(existing) => existing,
            None => self.frame.empty(n.rect)?,
        };
        if has_children && !inherited_tints.is_empty() {
            let next = self.apply_tint_list(layer, inherited_tints.iter().copied())?;
            if next.id != layer.id {
                self.frame.release(&[layer]);
            }
            layer = next;
        }
        let clip = n.clip.then_some(fill);
        let mask_id = n.mask_id.as_ref();
        if let Some(id) = mask_id {
            let empty = self.frame.empty(n.rect)?;
            if let Some(mask_node) = self.scene.nodes.get(id) {
                return Ok(ScalarEnter::Push(ScalarFrame::Node(Box::new(
                    ScalarNodeFrame {
                        node: n,
                        layer,
                        fill,
                        clip,
                        mask_id,
                        mask_surface: None,
                        has_backdrop: backdrop_effect.is_some(),
                        tint_depth,
                        inherited_tints,
                        has_children,
                        depth,
                        phase: ScalarNodePhase::WaitMaskNode { empty, mask_node },
                    },
                ))));
            }
            return Ok(ScalarEnter::Push(ScalarFrame::Node(Box::new(
                ScalarNodeFrame {
                    node: n,
                    layer,
                    fill,
                    clip,
                    mask_id,
                    mask_surface: Some(empty),
                    has_backdrop: backdrop_effect.is_some(),
                    tint_depth,
                    inherited_tints,
                    has_children,
                    depth,
                    phase: ScalarNodePhase::WaitMaskedContent,
                },
            ))));
        }
        if !n.children.is_empty() {
            return Ok(ScalarEnter::Push(ScalarFrame::Node(Box::new(
                ScalarNodeFrame {
                    node: n,
                    layer,
                    fill,
                    clip,
                    mask_id,
                    mask_surface: None,
                    has_backdrop: backdrop_effect.is_some(),
                    tint_depth,
                    inherited_tints,
                    has_children,
                    depth,
                    phase: ScalarNodePhase::WaitChildren,
                },
            ))));
        }
        let frame = ScalarNodeFrame {
            node: n,
            layer,
            fill,
            clip,
            mask_id,
            mask_surface: None,
            has_backdrop: backdrop_effect.is_some(),
            tint_depth,
            inherited_tints,
            has_children,
            depth,
            phase: ScalarNodePhase::WaitChildren,
        };
        Ok(ScalarEnter::Done(self.finish_scalar_node(frame)?))
    }

    #[inline(never)]
    fn finalize_scalar_mask(
        &mut self,
        mask_id: Option<&String>,
        mask_node: &GpuNode,
        empty: Surface,
        (raw, extra, _): ScalarLayer,
    ) -> Result<Surface, String> {
        let mut target = empty;
        for (shadow, blend_mode) in extra {
            let next = self.compose(shadow, target, &blend_mode, mask_node.opacity, None)?;
            self.frame.release(&[shadow, target]);
            target = next;
        }
        let masked = self.compose(raw, target, "normal", mask_node.opacity, None)?;
        self.frame.release(&[raw, target]);
        self.release_path_mask(&mask_node.fill);
        if let Some(id) = mask_id
            && self
                .scene
                .nodes
                .get(id)
                .is_some_and(|n| n.mask_type.as_deref() == Some("luminance"))
        {
            let next = self.frame.run(30., masked.rect, &[masked], |_| {})?;
            self.frame.release(&[masked]);
            return Ok(next);
        }
        Ok(masked)
    }

    fn start_scalar_masked_content(
        &mut self,
        node_frame: &mut ScalarNodeFrame<'c>,
    ) -> Result<Option<ScalarListFrame<'c>>, String> {
        let n = node_frame.node;
        let children: Vec<&'c String> = n
            .children
            .iter()
            .filter(|id| Some(*id) != node_frame.mask_id)
            .collect();
        let copy = if n.passthrough {
            self.copy(node_frame.layer, node_frame.layer.rect)?
        } else {
            self.frame.empty(node_frame.layer.rect)?
        };
        if children.is_empty() {
            let combined = if n.passthrough {
                self.interpolate(copy, node_frame.layer, 1., node_frame.mask_surface)?
            } else {
                self.compose(
                    copy,
                    node_frame.layer,
                    "normal",
                    1.,
                    node_frame.mask_surface,
                )?
            };
            self.frame.release(&[copy]);
            if combined.id != node_frame.layer.id {
                self.frame.release(&[node_frame.layer]);
            }
            node_frame.layer = combined;
            return Ok(None);
        }
        let next_depth = node_frame.depth + 1;
        if next_depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        node_frame.phase = ScalarNodePhase::WaitMaskedContent;
        Ok(Some(ScalarListFrame {
            ids: children,
            at: 0,
            target: copy,
            clip: node_frame.clip,
            depth: next_depth,
            pending_node: None,
        }))
    }

    #[inline(never)]
    fn apply_scalar_backdrop(
        &mut self,
        n: &GpuNode,
        fx: &Effect,
        backdrop: Surface,
        fill: Surface,
        layer: Surface,
    ) -> Result<Surface, String> {
        let sketch_backdrop = fx.sketch_backdrop
            || fx
                .gradient_blur
                .as_ref()
                .is_some_and(|g| g.sketch.is_some());
        if let Some((bounds, ramp)) = n
            .rotated_backdrop_bounds
            .zip(fx.gradient_blur.as_ref().filter(|g| g.sketch.is_some()))
            .filter(|_| fx.radius > 0.)
        {
            let sigma = fx.sketch_backdrop_sigma(n.matrix.max_scale());
            let reach = futureox_design_kernel::sketch_progressive_blur::read_reach(ramp, sigma);
            let capture =
                futureox_design_kernel::sketch_progressive_blur::rotated_local_capture_rect(
                    n.matrix, n.inverse, n.size, n.rect, reach,
                )
                .ok_or("Invalid rotated Sketch backdrop capture")?;
            let [a, b, c, d, tx, ty] = n.matrix.0;
            let [sx, sy] = [a.hypot(b), c.hypot(d)];
            let copy = self.frame.run(26., capture, &[backdrop], |u| {
                u[36..40].copy_from_slice(&bounds.map(|v| v as f32));
                u[40..42].copy_from_slice(&[sx as f32, sy as f32]);
                u[44..46].copy_from_slice(&[tx as f32, ty as f32]);
                u[48..52].copy_from_slice(&[a as f32, b as f32, c as f32, d as f32]);
                u[52..55].copy_from_slice(&[1., 1., 1.]);
            })?;
            let local_matrix = futureox_design_kernel::math::Transform([sx, 0., 0., sy, 0., 0.]);
            let mixed = match self.sketch_blur_ramp_with_matrix(
                copy,
                n,
                local_matrix,
                fx,
                sigma,
                true,
                [0., 0.],
            ) {
                Ok(s) => s,
                Err(e) => {
                    self.frame.release(&[copy]);
                    return Err(e);
                }
            };
            if mixed.id != copy.id {
                self.frame.release(&[copy]);
            }
            let blurred = match self.backdrop_color_controls(mixed, fx) {
                Ok(s) => s,
                Err(e) => {
                    self.frame.release(&[mixed]);
                    return Err(e);
                }
            };
            if mixed.id != blurred.id {
                self.frame.release(&[mixed]);
            }
            let [ia, ib, ic, id, itx, ity] = n.inverse.0;
            let (rx, ry) = (f64::from(n.rect.x), f64::from(n.rect.y));
            let itx_rel = (ia * rx + ic * ry + itx) as f32;
            let ity_rel = (ib * rx + id * ry + ity) as f32;
            let next = match self.frame.run(26., n.rect, &[blurred, fill], |u| {
                u[36..40].copy_from_slice(&bounds.map(|v| v as f32));
                u[40..43].copy_from_slice(&[ia as f32, ic as f32, itx_rel]);
                u[44..47].copy_from_slice(&[ib as f32, id as f32, ity_rel]);
                u[48..50].copy_from_slice(&[sx as f32, sy as f32]);
                u[52..56].copy_from_slice(&[1., 1., 2., 1.]);
            }) {
                Ok(s) => s,
                Err(e) => {
                    self.frame.release(&[blurred]);
                    return Err(e);
                }
            };
            self.frame.release(&[blurred, layer]);
            return Ok(next);
        }
        let frost = n
            .glass_shape
            .as_ref()
            .and_then(|_| fx.sketch_frost_aperture(n.matrix, n.backdrop_box));
        let mixed = if let Some(aperture) = frost {
            let copy = self.copy(backdrop, aperture)?;
            self.backdrop_blur(copy, n, fx, false, n.backdrop_box)?
        } else if sketch_backdrop {
            let [x, y, w, h] = n.backdrop_box;
            let capture = Rect::new(x as i32, y as i32, w as u32, h as u32);
            let copy = self.frame.acquire(capture)?;
            let mut u = parameters(capture, &[backdrop]);
            u[0] = x as f32;
            u[1] = y as f32;
            if n.rotated_backdrop_bounds.is_some() {
                u[16] = 26.;
                Self::backdrop_capture_uniforms(n, true, &mut u);
            }
            self.frame.draw(copy, u, &[backdrop], false, None)?;
            self.backdrop_blur(copy, n, fx, true, n.backdrop_box)?
        } else if fx.kind == "background-blur"
            && fx
                .gradient_blur
                .as_ref()
                .is_some_and(|gradient| gradient.sketch.is_none())
        {
            let copy = self.copy(backdrop, n.rect)?;
            self.backdrop_blur(copy, n, fx, false, n.backdrop_box)?
        } else {
            let copy = self.copy(backdrop, n.rect)?;
            let radius = fx.backdrop_radius() * n.matrix.max_scale();
            // Only precompile the filter when the scalar glass backdrop
            // actually dispatches a float filter pass.
            if cfg!(windows)
                && !self.frame.byte_targets()
                && fx.kind == "glass"
                && n.glass_shape.is_some()
                && fx.evaluated_glass().is_some()
                && radius > 0.
                && radius <= 512.
                && (self.scene.integrated_blur
                    || futureox_design_kernel::effects::gaussian_box_radii(radius / 2.)?
                        .iter()
                        .any(|r| *r > 0))
            {
                self.frame.prepare_glass_texture(n, Some((copy, backdrop)))?;
            }
            let raw = self.blur(copy, radius, false)?;
            let mixed = self.gradient_blur(copy, raw, n, fx)?;
            if mixed.id != raw.id && raw.id != copy.id {
                self.frame.release(&[raw]);
            }
            if mixed.id != copy.id {
                self.frame.release(&[copy]);
            }
            mixed
        };
        let blurred = self.backdrop_color_controls(mixed, fx)?;
        if mixed.id != blurred.id {
            self.frame.release(&[mixed]);
        }
        let next = if fx.kind == "glass" {
            self.glass(blurred, fill, n, fx, false, None)?
        } else {
            self.compose(blurred, layer, "normal", 1., Some(fill))?
        };
        self.frame.release(&[blurred, layer]);
        Ok(next)
    }

    #[inline(never)]
    fn finish_scalar_node(&mut self, frame: ScalarNodeFrame<'c>) -> Result<ScalarLayer, String> {
        let ScalarNodeFrame {
            node: n,
            mut layer,
            fill,
            clip,
            mask_surface,
            has_backdrop,
            tint_depth,
            inherited_tints,
            has_children,
            ..
        } = frame;
        if let Some(clip) = clip
            && clip.id != fill.id
            && mask_surface.is_none_or(|m| m.id != clip.id)
        {
            self.frame.release(&[clip]);
        }
        if let Some(mask) = mask_surface {
            self.frame.release(&[mask]);
        }
        for s in &n.strokes {
            let raw = self.mask(&s.path, 4)?;
            let mask = if s.align != "center" {
                self.combine(raw, fill, n.rect, s.align == "outside")?
            } else {
                raw
            };
            let painted = self.paint(n, &s.paint, mask, 4)?;
            layer = self.merge(painted, layer, &s.paint.blend, 1., None)?;
            self.frame.release(&[painted]);
            if mask.id != raw.id {
                self.frame.release(&[mask]);
            }
            self.release_path_mask(&s.path);
        }
        let own_tints = node_tints(n);
        if !has_children {
            layer = self.apply_tint_list(layer, inherited_tints.iter().copied())?;
            layer = self.apply_tint_list(layer, own_tints)?;
        }
        self.inherited_tints.truncate(tint_depth);
        let sc = n.matrix.max_scale();
        let separate_outer_shadows =
            n.separate_outer_shadows || has_blended_outer_shadow(n.mask, &n.effects);
        let mut under_shadows: Vec<(Surface, String)> = Vec::new();
        let shares_shadow_basis = separate_outer_shadows
            || n.effects
                .iter()
                .filter(|fx| fx.visible && matches!(fx.kind.as_str(), "shadow" | "inner-shadow"))
                .take(2)
                .count()
                == 2;
        let mut shadow_basis = None;
        // A layer filter replaces the shape a later shadow could knock out.
        // The CPU keeps its authored fill contour as the geometric knockout
        // source in that case only.
        let mut silhouette_blurred = false;
        for (effect_index, fx) in n.effects.iter().enumerate() {
            if !fx.visible || matches!(fx.kind.as_str(), "background-blur" | "glass") {
                continue;
            }
            let shadow_effect = matches!(fx.kind.as_str(), "shadow" | "inner-shadow");
            if shadow_effect {
                if shares_shadow_basis {
                    shadow_basis.get_or_insert(layer);
                }
            } else if let Some(basis) = shadow_basis.take() {
                self.release_except([basis], &[layer]);
            }
            if fx.kind == "texture" && fx.texture_amount() == 0. {
                continue;
            }
            if fx.kind == "color-controls" {
                let next = self.color_controls(layer, fx.color_controls.as_ref())?;
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if matches!(
                fx.kind.as_str(),
                "gaussian-blur" | "motion-blur" | "zoom-blur"
            ) {
                silhouette_blurred = true;
                let next = self.spatial_blur(layer, n, fx, false)?;
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if fx.kind == "blur" {
                if fx.blur_radius() > 0. || fx.gradient_blur.is_some() {
                    silhouette_blurred = true;
                }
                let next = if fx.gradient_blur.is_some() {
                    self.progressive_layer_blur(layer, n, fx, sc)?
                } else {
                    self.blur(layer, fx.blur_radius() * sc, false)?
                };
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if shadow_effect {
                let inner = fx.kind == "inner-shadow";
                let basis = shadow_basis.unwrap_or(layer);
                let spread_key =
                    futureox_design_kernel::sketch_shadow_optics::spread_path_key(&n.id, fx);
                let spread_path = self.scene.shadow_spread_paths.get(&spread_key);
                // `showShadowBehindNode: false` knocks the shadow out with the
                // authored fill geometry, not the rendered layer alpha. That
                // keeps clipped frames, translucent fills and stroked shapes
                // at the CPU's full-strength outer shadow.
                let geometric = geometric_shadow(n, fx, inner, silhouette_blurred);
                let glass_cast =
                    !inner && casts_glass_shadow_silhouette(n) && !geometric && !fx.shadow_knockout;
                let fill_mask = if geometric || glass_cast {
                    Some(self.mask(&n.fill, 4)?)
                } else {
                    None
                };
                let cast = if let Some(mask) = fill_mask {
                    if mask.rect == n.rect {
                        mask
                    } else {
                        self.copy(mask, n.rect)?
                    }
                } else {
                    basis
                };
                let blurred = self.filtered_shadow_alpha(cast, n, fx, spread_path, sc)?;
                let color = rgb(self.scene, &fx.color)?;
                let shape = if inner || fx.shadow_knockout {
                    basis
                } else {
                    layer
                };
                let offset = effect_paint_offset(n.matrix, fx);
                let mut shadow_inputs = vec![shape, blurred];
                if let Some(mask) = fill_mask {
                    shadow_inputs.push(mask);
                }
                let shadow = self.frame.run(6., n.rect, &shadow_inputs, |u| {
                    u[28..32].copy_from_slice(&[0., color[0], color[1], color[2]]);
                    u[32] =
                        fx.opacity as f32 * self.scene.colors.get(&fx.color).map_or(1., |c| c[3]);
                    if geometric {
                        // Knock out with max(fill_mask, basis.a) over (1 - basis.a).
                        u[42] = 1.;
                    } else if fx.shadow_knockout {
                        u[41] = 1. / n.shadow_paint_alpha.unwrap_or(1.);
                    }
                    u[36..40].copy_from_slice(&[
                        1.,
                        offset.x as f32,
                        offset.y as f32,
                        f32::from(inner),
                    ]);
                })?;
                if let Some(mask) = fill_mask {
                    self.release_except([cast, blurred], &[layer, basis, mask]);
                } else {
                    self.release_except([blurred], &[layer, basis]);
                }
                if inner {
                    let next = self.compose(shadow, layer, fx.effective_blend(), 1., None)?;
                    self.release_except([layer, shadow], shadow_basis.as_slice());
                    layer = next;
                } else if separate_outer_shadows {
                    under_shadows.push((shadow, fx.effective_blend().to_owned()));
                } else {
                    let next = self.compose(layer, shadow, "normal", 1., None)?;
                    self.release_except([layer, shadow], shadow_basis.as_slice());
                    layer = next;
                }
            } else if fx.kind == "noise" || fx.kind == "texture" {
                let texture_blend = if fx.kind == "texture" {
                    blend(fx.effective_blend())?
                } else {
                    0.
                };
                let mut inputs = vec![layer];
                if let Some(field) = self.texture_parameters(n, fx)? {
                    inputs.push(field);
                }
                let mut noise_u = [0_f32; 256];
                if fx.kind == "noise" {
                    configure_noise_uniforms(self.scene, fx, &mut noise_u)?;
                }
                let next = self.frame.run(
                    if fx.kind == "noise" { 7. } else { 8. },
                    n.rect,
                    &inputs,
                    |u| {
                        for i in 0..4 {
                            u[20 + i] = n.inverse.0[i] as f32;
                            u[180 + i] = n.matrix.0[i] as f32;
                        }
                        u[24..28].copy_from_slice(&[
                            n.inverse.0[4] as f32,
                            n.inverse.0[5] as f32,
                            n.size[0] as f32,
                            n.size[1] as f32,
                        ]);
                        if fx.kind == "noise" && fx.noise.is_some() {
                            u[28..40].copy_from_slice(&noise_u[28..40]);
                            u[44..48].copy_from_slice(&noise_u[44..48]);
                        } else if fx.kind == "texture" {
                            u[46] = texture_blend;
                        }
                        u[42] = f32::from(fx.texture.is_some());
                        u[43] = f32::from(fx.texture.as_ref().is_some_and(|t| t.clip_to_shape));
                        u[40..42].copy_from_slice(&[
                            if fx.kind == "noise" {
                                fx.amount as f32
                            } else {
                                (fx.amount * fx.opacity * 2.) as f32
                            },
                            fx.opacity as f32,
                        ]);
                    },
                )?;
                self.frame.release(&[layer]);
                layer = next;
            } else if fx.kind == "shader" {
                layer = self.apply_shader_effect_scalar(n, effect_index, layer)?;
            }
        }
        if let Some(basis) = shadow_basis {
            self.release_except([basis], &[layer]);
        }
        // Texture displacement can lower alpha without changing fill coverage.
        let coverage = (has_backdrop && !silhouette_blurred)
            .then_some((fill, n.rotated_backdrop_bounds.is_some()));
        Ok((layer, under_shadows, coverage))
    }
}
