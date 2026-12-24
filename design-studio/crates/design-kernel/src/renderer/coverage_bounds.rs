use crate::{math::Rect, raster::Coverage};

/// Axis-aligned bounds of mask samples that can change a composited pixel.
/// Coverage of zero multiplies the backdrop to zero, so glass shading outside
/// this box does not affect the layer.
pub(super) fn nonzero_coverage_bounds(mask: &impl Coverage) -> Option<Rect> {
    let rect = mask.rect();
    let mut min_x = rect.right();
    let mut min_y = rect.bottom();
    let mut max_x = rect.x - 1;
    let mut max_y = rect.y - 1;
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            if mask.at(x, y) > 0. {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if max_x < min_x || max_y < min_y {
        return None;
    }
    Some(Rect::new(
        min_x,
        min_y,
        (max_x - min_x + 1) as u32,
        (max_y - min_y + 1) as u32,
    ))
}
