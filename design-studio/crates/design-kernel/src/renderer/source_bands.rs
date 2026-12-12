//! Exact row bands for deeply nested, file-backed analytic groups.
//! The full scene is prepared once. Only the lifetime and height of local
//! compositing surfaces change; the camera and the frame's ledger stay fixed.
use super::{Node, Painter, Pixel, Rect};

impl Painter<'_> {
    pub(super) fn source_group_bands(
        &self,
        node: &Node,
        parent: Rect,
    ) -> Result<Option<(Rect, u32)>, String> {
        if !self
            .images
            .source
            .as_ref()
            .is_some_and(|source| source.is_cpu_frame())
            || self.coverage_compatible
            || self.doc.color_management.is_some()
            || self.display_degrade
            || self.png_region
            || self.compact_export_groups
            || self.pose_prefix.is_some()
            || node.kind != "group"
            || node.render_children().is_empty()
        {
            return Ok(None);
        }
        let Some(prepared) = self.prepared.get(&node.id) else {
            return Ok(None);
        };
        let domain = prepared.bounds.intersect(parent).intersect(self.extent);
        if domain.empty() || domain.h <= 1 {
            return Ok(None);
        }
        let Some(bytes_per_row) = self.local_row_bytes(node, domain)? else {
            return Ok(None);
        };
        // Halve the storage height until one complete stack fits. This is
        // only a plan. Every actual surface and mask still calls reserve(),
        // so neither the live-byte nor the cumulative work limit can widen.
        let mut rows = domain.h;
        while !self
            .budget
            .admits(bytes_per_row.saturating_mul(rows as usize), 0)
        {
            // Bound repeated traversal and bitmap opens on hostile stacks.
            // If the stack cannot fit, the normal ledger remains authoritative.
            if rows <= domain.h.div_ceil(16) {
                return Ok(None);
            }
            rows = rows.div_ceil(2);
        }
        Ok((rows < domain.h).then_some((domain, rows)))
    }

    fn local_row_bytes(&self, node: &Node, domain: Rect) -> Result<Option<usize>, String> {
        crate::render_cancellation::checkpoint()?;
        // Unknown effects and all neighbourhood reads keep the original
        // domain. Color controls transform one pixel independently.
        if node
            .effects
            .iter()
            .any(|fx| fx.visible && fx.kind != "color-controls")
        {
            return Ok(None);
        }
        let mut deepest = if crate::individual_stroke::node_has_visible_stroke(node) {
            domain.w as usize * size_of::<f32>()
        } else {
            0
        };
        for id in node.render_children() {
            let child = &self.doc.nodes[id];
            if !child.visible || child.opacity <= 0. {
                continue;
            }
            let Some(prepared) = self.prepared.get(id) else {
                continue;
            };
            let Some(bytes) = self.local_row_bytes(child, domain.intersect(prepared.bounds))?
            else {
                return Ok(None);
            };
            deepest = deepest.max(bytes);
        }
        // Siblings are drawn sequentially. A mask group retains its layer,
        // the mask and the content surface while drawing a child.
        let planes = if self.doc.mask_child(node).is_some() {
            3
        } else {
            1
        };
        let stride = planes * size_of::<Pixel>() + size_of::<f32>();
        Ok(Some(deepest.saturating_add(domain.w as usize * stride)))
    }
}

#[cfg(test)]
mod tests;
