use super::{ExactViewportKey, RenderOptions};

/// Integer device translation from a retained camera of the same frame.
/// `None` when the pictures cannot be the same samples shifted by whole pixels.
pub(super) fn integer_pan_delta(
    key: &ExactViewportKey,
    byte_len: usize,
    options: &RenderOptions,
    revision: u64,
    expected: usize,
) -> Option<(i32, i32, i32)> {
    if key.revision != revision
        || key.page != options.page_id
        || key.width != options.width
        || key.height != options.height
        || key.zoom != options.view.zoom.to_bits()
        || key.profile != options.raster_profile
        || key.transparent != options.transparent
        || key.grid != options.grid
        || byte_len != expected
    {
        return None;
    }
    let old_x = f64::from_bits(key.x);
    let old_y = f64::from_bits(key.y);
    let dx = options.view.x - old_x;
    let dy = options.view.y - old_y;
    if !dx.is_finite()
        || !dy.is_finite()
        || dx.fract() != 0.
        || dy.fract() != 0.
        || old_x.fract() != options.view.x.fract()
        || old_y.fract() != options.view.y.fract()
    {
        return None;
    }
    let dx_i = dx as i32;
    let dy_i = dy as i32;
    if dx as f64 != f64::from(dx_i) || dy as f64 != f64::from(dy_i) || (dx_i == 0 && dy_i == 0) {
        return None;
    }
    let width = options.width as i32;
    let height = options.height as i32;
    if dx_i.abs() >= width || dy_i.abs() >= height {
        return None;
    }
    Some((dx_i, dy_i, dx_i.abs().saturating_add(dy_i.abs())))
}
