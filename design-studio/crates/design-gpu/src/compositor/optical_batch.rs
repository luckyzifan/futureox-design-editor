use super::GpuNode;

/// No pixel contribution does not imply a no-op for glass prefix traversal.
/// Only skip such leaves inside an instance run if they have no optical link.
pub(super) fn no_paint(n: &GpuNode, fuse_noop: bool) -> bool {
    n.opacity <= 0.
        || (fuse_noop
            && n.opacity == 1.
            && n.blend == "normal"
            && !n.passthrough
            && !n.mask
            && n.mask_id.is_none()
            && n.tint.is_none()
            && !n.clip
            && n.texture_replay.is_none()
            && n.children.is_empty()
            && n.effects.is_empty()
            && n.strokes.is_empty()
            && n.fills.iter().all(|paint| !paint.visible))
}
