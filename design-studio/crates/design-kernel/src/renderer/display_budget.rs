use super::COMPOSITING_BYTES;
use crate::{
    blend::Pixel,
    math::{Point, Rect, Transform},
    scene::{Document, Node, Page},
};
use std::collections::HashSet;

pub(crate) fn display_pressure(error: &str) -> bool {
    error == "Compositing memory budget exceeded"
        || error == "Combined filter dependency halo exceeds 2048 device pixels"
        || error == "Combined zoom source dependency halo exceeds 2048 device pixels"
        || error == "Zoom source filter halo exceeds 2048 device pixels"
        || error == "Frame compositing work budget exceeded"
        || error.starts_with("Gaussian sigma must be in")
        || error == "Sketch progressive blur sigma must be in [0,512]"
        || error == "Progressive background blur sigma must be in [0, 512]"
        || error == "Layer surface exceeds 16 million pixels"
}

/// One live surface on the degraded display path. Eight of them have to fit
/// in the compositing ledger (target, layer, and filter scratch). A single
/// 16-million-pixel surface would consume the whole 256 MiB by itself.
pub(super) fn display_surface_pixel_cap() -> u64 {
    let slot = std::mem::size_of::<crate::blend::Pixel>().max(1);
    ((COMPOSITING_BYTES / (8 * slot)) as u64).min(16_000_000)
}

fn clipped_frame_outside_rect(doc: &Document, n: &Node, matrix: Transform, rect: Rect) -> bool {
    if n.kind != "frame"
        || !n.clip
        || n.mask
        || n.blend != "normal"
        || n.boolean_operation.is_some()
        || n.outline_mask_node(false).is_some()
        || doc.mask_child(n).is_some()
        || n.effects.iter().any(|e| e.visible)
        || !n.width.is_finite()
        || !n.height.is_finite()
        || n.width < 0.
        || n.height < 0.
    {
        return false;
    }
    let corners = [
        matrix.point(Point::new(0., 0.)),
        matrix.point(Point::new(n.width, 0.)),
        matrix.point(Point::new(0., n.height)),
        matrix.point(Point::new(n.width, n.height)),
    ];
    if corners.iter().any(|p| !p.finite()) {
        return false;
    }
    let min_x = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min) - 2.;
    let min_y = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min) - 2.;
    let max_x = corners.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max) + 2.;
    let max_y = corners.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max) + 2.;
    max_x <= f64::from(rect.x)
        || min_x >= f64::from(rect.right())
        || max_y <= f64::from(rect.y)
        || min_y >= f64::from(rect.bottom())
}

pub(super) fn page_exceeds_display_budget(
    doc: &Document,
    page: &Page,
    options: &super::RenderOptions,
) -> bool {
    let viewport = Rect::new(0, 0, options.width, options.height);
    let camera = Transform([
        options.view.zoom,
        0.,
        0.,
        options.view.zoom,
        options.view.x,
        options.view.y,
    ]);
    let has_backdrop = doc
        .nodes
        .values()
        .any(|node| node.visible && super::node_needs_extended_target(node));
    let cull_rect = if has_backdrop {
        viewport.expand(2048)
    } else {
        viewport
    };
    let mut max_halo = 0.0f64;
    let mut seen = HashSet::<&str>::new();
    fn walk<'a>(
        doc: &'a Document,
        id: &'a str,
        parent_matrix: Transform,
        cull_rect: Rect,
        max_halo: &mut f64,
        seen: &mut HashSet<&'a str>,
    ) -> bool {
        if !seen.insert(id) {
            return false;
        }
        let Some(n) = doc.nodes.get(id) else {
            return false;
        };
        if !n.visible {
            return false;
        }
        let matrix = parent_matrix.concat(n.transform);
        // Skip neutral clipped frames that cannot contribute inside the viewport
        // so offscreen clipped effects never force degraded rendering (#5814).
        if clipped_frame_outside_rect(doc, n, matrix, cull_rect) {
            return false;
        }
        let has_effects = n.effects.iter().any(|e| e.visible);
        if has_effects {
            let scale = matrix.max_scale();
            if !scale.is_finite() || scale > 1e6 {
                return true;
            }
            let halo = n.effect_outset(scale.max(1e-6));
            if !halo.is_finite() {
                return true;
            }
            *max_halo = max_halo.max(halo);
        }
        n.children
            .iter()
            .any(|child| walk(doc, child, matrix, cull_rect, max_halo, seen))
    }
    let unbounded = page
        .children
        .iter()
        .any(|id| walk(doc, id, camera, cull_rect, &mut max_halo, &mut seen));
    if unbounded || max_halo <= 0. {
        return unbounded;
    }
    let halo = max_halo.ceil().min(2048.) as i32;
    let extent = viewport.expand(halo.max(0));
    let pixels = u64::from(extent.w).saturating_mul(u64::from(extent.h));
    // Target, layer, and two filter buffers. This is a lower bound on a
    // single effect stack, not a sum across sibling layers.
    let oversized = pixels
        .saturating_mul(4)
        .saturating_mul(std::mem::size_of::<Pixel>() as u64)
        > COMPOSITING_BYTES as u64
        || pixels > 16_000_000;
    // A single analytic lens reads a certified subset of this rectangle.
    // Let the exact planner try those reads before choosing a preview.
    oversized && (max_halo > 2048. || !super::regional_glass_page(doc, &page.children))
}
