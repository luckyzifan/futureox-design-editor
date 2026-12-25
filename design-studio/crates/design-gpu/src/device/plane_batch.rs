//! 4-MRT coherent-plane render-pass coalescing, program definitions, and hazard checks.
//!
//! Mirrors single-target `pending_draws` for 4-plane MRT targets:
//! - `empty_planes` defers its `LoadOp::Clear(TRANSPARENT)` so an immediately
//!   following MRT draw targeting the same four surfaces folds the clear into
//!   one render pass.
//! - Consecutive MRT draws (`draw_instances_planes`, `merge15_planes`,
//!   `replace_planes`, etc.) sharing the exact same `[usize; 4]` targets
//!   coalesce into a single `begin_render_pass`, skipping redundant pipeline
//!   and scissor state changes.
//! - Any target mismatch, single-target draw, `snapshot`, `submit`, readback,
//!   or release of a referenced surface flushes the pending pass first.

use super::{Frame, PendingDraw, Surface};
use futureox_design_kernel::math::Rect;
use std::cell::OnceCell;

/// Fused coherent-plane programs: one MRT draw writes the same per-plane
/// fragment expression the four single-plane draws encoded, at the same stream
/// position, with the same uniform block. `input_groups` is how many extra
/// per-plane texture groups the shader reads (1 = second input, 2 = third).
#[derive(Clone, Copy)]
pub(super) enum PlaneProgram {
    Copy,
    Merge15,
    SolidOver,
    Compose3,
    Replace,
    Combine1,
}

pub(super) struct PlanePrograms {
    pub(super) copy: OnceCell<wgpu::RenderPipeline>,
    pub(super) merge15: OnceCell<wgpu::RenderPipeline>,
    pub(super) solid_over: OnceCell<wgpu::RenderPipeline>,
    pub(super) compose3: OnceCell<wgpu::RenderPipeline>,
    pub(super) replace: OnceCell<wgpu::RenderPipeline>,
    pub(super) combine1: OnceCell<wgpu::RenderPipeline>,
}

impl PlanePrograms {
    pub(super) fn new() -> Self {
        Self {
            copy: OnceCell::new(),
            merge15: OnceCell::new(),
            solid_over: OnceCell::new(),
            compose3: OnceCell::new(),
            replace: OnceCell::new(),
            combine1: OnceCell::new(),
        }
    }
}

impl PlaneProgram {
    pub(super) fn entry(self) -> &'static str {
        match self {
            PlaneProgram::Copy => "fragmentPlanesCopy",
            PlaneProgram::Merge15 => "fragmentPlanesMerge15",
            PlaneProgram::SolidOver => "fragmentPlanesSolidOver",
            PlaneProgram::Compose3 => "fragmentPlanesCompose3",
            PlaneProgram::Replace => "fragmentPlanesReplace",
            PlaneProgram::Combine1 => "fragmentPlanesCombine1",
        }
    }
    /// Index into `NativeGpu::plane_layouts`: the copy program reads only the
    /// primary `Vector inputs` group, the others add per-plane input groups.
    pub(super) fn input_groups(self) -> usize {
        match self {
            PlaneProgram::Copy => 0,
            PlaneProgram::Merge15 | PlaneProgram::SolidOver | PlaneProgram::Combine1 => 1,
            PlaneProgram::Compose3 | PlaneProgram::Replace => 2,
        }
    }
    /// Premultiplied source-over destination attachment (in-place merge).
    pub(super) fn blend(self) -> bool {
        matches!(self, PlaneProgram::Merge15)
    }
}

pub(super) struct PlanePassSpec<'a> {
    pub(super) label: &'static str,
    pub(super) targets: [Surface; 4],
    pub(super) primary: &'a [Surface; 4],
    pub(super) secondary: Option<&'a [Surface; 4]>,
    pub(super) tertiary: Option<&'a [Surface; 4]>,
    pub(super) u: [f32; 256],
    pub(super) program: PlaneProgram,
    pub(super) clear: bool,
    pub(super) scissor: Option<Rect>,
}

/// Attachment for one coherent sample plane: preserve the destination content
/// around the batch exactly like the four single-target passes did.
pub(super) fn planes_attachment(view: &wgpu::TextureView) -> wgpu::RenderPassColorAttachment<'_> {
    wgpu::RenderPassColorAttachment {
        view,
        depth_slice: None,
        resolve_target: None,
        ops: wgpu::Operations {
            load: wgpu::LoadOp::Load,
            store: wgpu::StoreOp::Store,
        },
    }
}

/// Attachment for one coherent sample plane a fused program overwrites
/// completely: the transparent clear the four single-target passes opened with.
pub(super) fn clear_planes_attachment(
    view: &wgpu::TextureView,
) -> wgpu::RenderPassColorAttachment<'_> {
    wgpu::RenderPassColorAttachment {
        view,
        depth_slice: None,
        resolve_target: None,
        ops: wgpu::Operations {
            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
            store: wgpu::StoreOp::Store,
        },
    }
}

pub(super) fn plane_bind_entry(
    binding: u32,
    view: &wgpu::TextureView,
) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry {
        binding,
        resource: wgpu::BindingResource::TextureView(view),
    }
}

pub(super) struct PendingPlaneDraw<'a> {
    pub(super) pipeline: &'a wgpu::RenderPipeline,
    pub(super) primary_bind: [usize; 4],
    pub(super) secondary_bind: Option<[usize; 4]>,
    pub(super) tertiary_bind: Option<[usize; 4]>,
    pub(super) uniform_offset: u32,
    pub(super) scissor: Option<[u32; 4]>,
    pub(super) instances: Option<u32>,
}

/// Pending 4-MRT render pass state for a single `[usize; 4]` plane target set.
pub(super) struct PendingPlaneBatch<'a> {
    pub(super) label: &'static str,
    pub(super) target: Option<[usize; 4]>,
    pub(super) clear: bool,
    pub(super) draws: Vec<PendingPlaneDraw<'a>>,
}

/// Cap per-release hazard scans so `release()` stays strictly `O(1)` even on
/// unusually long coalesced runs; runs above this threshold flush conservatively.
const MAX_HAZARD_SCAN: usize = 32;

impl<'a> PendingPlaneBatch<'a> {
    pub(super) fn new(capacity: usize) -> Self {
        Self {
            label: "Vector sample planes",
            target: None,
            clear: false,
            draws: Vec::with_capacity(capacity.min(64)),
        }
    }

    #[inline]
    pub(super) fn is_empty(&self) -> bool {
        self.target.is_none()
    }

    /// True if an incoming MRT operation on `target` (with load clear `clear`)
    /// cannot coalesce into the currently open plane pass and must flush first.
    #[inline]
    pub(super) fn should_flush_before(&self, target: [usize; 4], clear: bool) -> bool {
        let Some(current) = self.target else {
            return false;
        };
        current != target || (clear && !self.draws.is_empty())
    }

    /// True if any surface id in `ids` is targeted or sampled by the pending
    /// MRT pass (so releasing it must flush the pass before reuse).
    pub(super) fn references_any(&self, ids: &[usize]) -> bool {
        let Some(target) = self.target else {
            return false;
        };
        if ids.is_empty() {
            return false;
        }
        if self.draws.len() > MAX_HAZARD_SCAN {
            return true;
        }
        if ids.iter().any(|id| target.contains(id)) {
            return true;
        }
        self.draws.iter().any(|draw| {
            ids.iter().any(|id| {
                draw.primary_bind.contains(id)
                    || draw.secondary_bind.is_some_and(|b| b.contains(id))
                    || draw.tertiary_bind.is_some_and(|b| b.contains(id))
            })
        })
    }

    /// Queue a deferred transparent clear on four freshly acquired plane targets.
    /// Caller must flush any previous batch before calling.
    pub(super) fn queue_clear(&mut self, target: [usize; 4], label: &'static str) {
        debug_assert!(self.target.is_none());
        debug_assert!(self.draws.is_empty());
        self.target = Some(target);
        self.clear = true;
        self.label = label;
    }

    /// Append a draw to the active plane pass (or open one if empty).
    /// Caller must flush first whenever [`Self::should_flush_before`] is true.
    pub(super) fn push_draw(
        &mut self,
        target: [usize; 4],
        label: &'static str,
        clear: bool,
        draw: PendingPlaneDraw<'a>,
    ) {
        debug_assert!(!self.should_flush_before(target, clear));
        if self.target.is_none() {
            self.target = Some(target);
            self.clear = clear;
            self.label = label;
        } else {
            self.clear |= clear;
            if self.draws.is_empty() {
                self.label = label;
            }
        }
        self.draws.push(draw);
    }

    /// Take the pass header for flushing; caller drains `self.draws` inside
    /// `begin_render_pass`. Returns `None` when nothing is queued.
    pub(super) fn take_header(&mut self) -> Option<([usize; 4], &'static str, bool)> {
        let target = self.target.take()?;
        let clear = self.clear;
        self.clear = false;
        let label = self.label;
        if !clear && self.draws.is_empty() {
            return None;
        }
        Some((target, label, clear))
    }
}

impl Frame<'_> {
    pub(super) fn flush_pending_plane_draws(&mut self) {
        let Some((target_ids, label, clear)) = self.pending_planes.take_header() else {
            return;
        };
        let target_w = self.textures[target_ids[0]].width;
        let target_h = self.textures[target_ids[0]].height;
        let views = [
            &self.textures[target_ids[0]].view,
            &self.textures[target_ids[1]].view,
            &self.textures[target_ids[2]].view,
            &self.textures[target_ids[3]].view,
        ];
        self.passes += 1;
        let mut pass =
            self.encoder
                .as_mut()
                .unwrap()
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some(label),
                    color_attachments: &[
                        Some(if clear {
                            clear_planes_attachment(views[0])
                        } else {
                            planes_attachment(views[0])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[1])
                        } else {
                            planes_attachment(views[1])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[2])
                        } else {
                            planes_attachment(views[2])
                        }),
                        Some(if clear {
                            clear_planes_attachment(views[3])
                        } else {
                            planes_attachment(views[3])
                        }),
                    ],
                    ..Default::default()
                });
        let full_scissor = [0, 0, target_w, target_h];
        let mut current_scissor = full_scissor;
        let mut current_pipeline_ptr: usize = 0;
        let mut solid_bound = false;
        let solid_bind = self.solid_bind.get();
        for draw in self.pending_planes.draws.drain(..) {
            let want_scissor = draw.scissor.unwrap_or(full_scissor);
            if want_scissor != current_scissor {
                pass.set_scissor_rect(
                    want_scissor[0],
                    want_scissor[1],
                    want_scissor[2],
                    want_scissor[3],
                );
                current_scissor = want_scissor;
            }
            let pipe_ptr = std::ptr::from_ref(draw.pipeline) as usize;
            if pipe_ptr != current_pipeline_ptr {
                pass.set_pipeline(draw.pipeline);
                current_pipeline_ptr = pipe_ptr;
                solid_bound = false;
            }
            pass.set_bind_group(
                0,
                &self.bind_groups[&draw.primary_bind],
                &[draw.uniform_offset],
            );
            if let Some(count) = draw.instances {
                if !solid_bound {
                    pass.set_bind_group(1, solid_bind.unwrap(), &[]);
                    solid_bound = true;
                }
                pass.draw(0..6, 0..count);
            } else {
                if let Some(bind) = &draw.secondary_bind {
                    pass.set_bind_group(1, &self.plane_binds[bind], &[]);
                    solid_bound = false;
                }
                if let Some(bind) = &draw.tertiary_bind {
                    pass.set_bind_group(2, &self.plane_binds[bind], &[]);
                }
                pass.draw(0..3, 0..1);
            }
        }
    }
}

/// Check whether a pending single-target draw batch references any of `ids`
/// (either as its output target or in any queued draw's input bind key).
pub(super) fn single_target_references_any(
    target: Option<usize>,
    draws: &[PendingDraw<'_>],
    ids: &[usize],
) -> bool {
    let Some(target) = target else {
        return false;
    };
    if draws.is_empty() || ids.is_empty() {
        return false;
    }
    if draws.len() > MAX_HAZARD_SCAN {
        return true;
    }
    if ids.contains(&target) {
        return true;
    }
    draws
        .iter()
        .any(|draw| ids.iter().any(|id| draw.bind_key.contains(id)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pure state-machine test fixture mirroring `PendingPlaneBatch` without
    /// requiring a live `wgpu::RenderPipeline` allocation.
    struct BatchModel {
        target: Option<[usize; 4]>,
        clear: bool,
        draws: Vec<([usize; 4], Option<[usize; 4]>, Option<[usize; 4]>)>,
        flushes: Vec<([usize; 4], bool, usize)>,
    }

    impl BatchModel {
        fn new() -> Self {
            Self {
                target: None,
                clear: false,
                draws: Vec::new(),
                flushes: Vec::new(),
            }
        }
        fn flush(&mut self) {
            if let Some(target) = self.target.take() {
                let clear = self.clear;
                self.clear = false;
                let count = self.draws.len();
                self.draws.clear();
                if clear || count > 0 {
                    self.flushes.push((target, clear, count));
                }
            }
        }
        fn empty_planes(&mut self, target: [usize; 4]) {
            self.flush();
            self.target = Some(target);
            self.clear = true;
        }
        fn draw(
            &mut self,
            target: [usize; 4],
            clear: bool,
            primary: [usize; 4],
            secondary: Option<[usize; 4]>,
            tertiary: Option<[usize; 4]>,
        ) {
            if let Some(current) = self.target
                && (current != target || (clear && !self.draws.is_empty()))
            {
                self.flush();
            }
            if self.target.is_none() {
                self.target = Some(target);
                self.clear = clear;
            } else {
                self.clear |= clear;
            }
            self.draws.push((primary, secondary, tertiary));
        }
    }

    #[test]
    fn empty_planes_folds_load_clear_into_following_mrt_draw_on_same_target() {
        let mut m = BatchModel::new();
        let t = [1, 2, 3, 4];
        m.empty_planes(t);
        m.draw(t, false, [5, 6, 7, 8], None, None);
        m.draw(t, false, [9, 10, 11, 12], Some([13, 14, 15, 16]), None);
        m.flush();
        assert_eq!(m.flushes, vec![(t, true, 2)]);
    }

    #[test]
    fn empty_planes_flushes_standalone_clear_when_read_by_different_target() {
        let mut m = BatchModel::new();
        let empty = [1, 2, 3, 4];
        let next = [5, 6, 7, 8];
        m.empty_planes(empty);
        // Next op reads `empty` as primary input and writes `next`.
        m.draw(next, true, empty, Some([9, 10, 11, 12]), None);
        m.flush();
        assert_eq!(m.flushes, vec![(empty, true, 0), (next, true, 1)]);
    }

    #[test]
    fn clear_true_after_existing_draw_on_same_target_flushes_first() {
        let mut m = BatchModel::new();
        let t = [1, 2, 3, 4];
        m.draw(t, false, [5, 6, 7, 8], None, None);
        m.draw(t, true, [9, 10, 11, 12], None, None);
        m.flush();
        assert_eq!(m.flushes, vec![(t, false, 1), (t, true, 1)]);
    }

    #[test]
    fn pending_plane_batch_empty_and_clear_only_behavior() {
        let mut batch = PendingPlaneBatch::new(8);
        assert!(batch.is_empty());
        assert!(!batch.should_flush_before([1, 2, 3, 4], false));
        assert!(!batch.references_any(&[1, 2]));

        batch.queue_clear([1, 2, 3, 4], "Clear sample planes");
        assert!(!batch.is_empty());
        assert!(!batch.should_flush_before([1, 2, 3, 4], false));
        assert!(!batch.should_flush_before([1, 2, 3, 4], true));
        assert!(batch.should_flush_before([5, 6, 7, 8], false));
        assert!(batch.references_any(&[3]));
        assert!(!batch.references_any(&[9, 10]));

        let header = batch.take_header();
        assert_eq!(header, Some(([1, 2, 3, 4], "Clear sample planes", true)));
        assert!(batch.is_empty());
        assert_eq!(batch.take_header(), None);
    }
}
