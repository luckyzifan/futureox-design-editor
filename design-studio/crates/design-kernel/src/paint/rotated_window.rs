use super::{ImageCoordinates, Rect, RotatedWindow};

const ROTATION_SCRATCH_LIMIT: usize = 64 * 1024 * 1024;
fn span_bytes(rows: (u32, u32), row_bytes: usize) -> Option<usize> {
    ((rows.1 - rows.0) as usize).checked_mul(row_bytes)
}
fn rotated_window_fits(
    coords: &ImageCoordinates,
    rect: Rect,
    row_bytes: usize,
) -> Option<(u32, u32)> {
    let rows = coords.source_texel_rows(rect)?;
    let bytes = span_bytes(rows, row_bytes)?;
    (bytes <= ROTATION_SCRATCH_LIMIT).then_some(rows)
}
fn max_rotated_extent(limit: u32, mut fits: impl FnMut(u32) -> bool) -> u32 {
    if limit == 0 || !fits(1) {
        return 0;
    }
    let mut best = 1u32;
    let mut lo = 1u32;
    let mut hi = limit;
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        if fits(mid) {
            best = mid;
            lo = mid + 1;
        } else if mid == 0 {
            break;
        } else {
            hi = mid - 1;
        }
    }
    best
}
/// Full footprint when it fits. Otherwise strips, or tiles when one device row
/// already crosses more source rows than the scratch can hold. Tiles advance
/// by their own height so the next strip does not reread the same rows per pixel.
pub(super) fn partition_rotated(
    coords: &ImageCoordinates,
    bounds: Rect,
    row_bytes: usize,
) -> Option<Vec<RotatedWindow>> {
    let mut windows = Vec::new();
    let mut y = bounds.y;
    let bottom = bounds.checked_bottom()?;
    let right_edge = bounds.checked_right()?;
    while y < bottom {
        let remaining_h = (bottom - y) as u32;
        let full = Rect::new(bounds.x, y, bounds.w, remaining_h);
        if let Some((y0, y1)) = rotated_window_fits(coords, full, row_bytes) {
            windows.push(RotatedWindow { rect: full, y0, y1 });
            break;
        }
        let strip_h = max_rotated_extent(remaining_h, |h| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, bounds.w, h), row_bytes).is_some()
        });
        if strip_h >= 1 {
            let rect = Rect::new(bounds.x, y, bounds.w, strip_h);
            let (y0, y1) = rotated_window_fits(coords, rect, row_bytes)?;
            windows.push(RotatedWindow { rect, y0, y1 });
            y += strip_h as i32;
            continue;
        }
        let remaining_w = (right_edge - bounds.x) as u32;
        let tile_w = max_rotated_extent(remaining_w, |w| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, w, 1), row_bytes).is_some()
        });
        if tile_w == 0 {
            return None;
        }
        let tile_h = max_rotated_extent(remaining_h, |h| {
            rotated_window_fits(coords, Rect::new(bounds.x, y, tile_w, h), row_bytes).is_some()
        })
        .max(1);
        let mut x = bounds.x;
        while x < right_edge {
            let w = ((right_edge - x) as u32).min(tile_w);
            let h = ((bottom - y) as u32).min(tile_h);
            let rect = Rect::new(x, y, w, h);
            if let Some((y0, y1)) = rotated_window_fits(coords, rect, row_bytes) {
                windows.push(RotatedWindow { rect, y0, y1 });
            } else {
                // An individual tile did not fit. Use the complete scanline
                // path instead of skipping the rest of its output rectangle.
                return None;
            }
            x += w as i32;
        }
        y += tile_h as i32;
    }
    Some(windows)
}
