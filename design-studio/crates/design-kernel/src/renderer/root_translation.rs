use super::{Document, HashSet, Transform};

/// Page-root translations share one world delta. Device coverage can reuse
/// the previous scanline program only when that delta lands on whole pixels
/// of the camera that compiled those programs.
pub(super) fn integer_page_root_device_shift(
    source: &Document,
    transforms: &std::collections::BTreeMap<String, Transform>,
    page_roots: &HashSet<String, foldhash::quality::RandomState>,
    zoom: Option<f64>,
) -> Option<(i32, i32)> {
    let zoom = zoom.filter(|zoom| zoom.is_finite() && *zoom > 0.)?;
    let mut delta: Option<(f64, f64)> = None;
    for (id, next) in transforms {
        if !page_roots.contains(id) {
            return None;
        }
        let old = &source.nodes.get(id)?.transform;
        let (dx, dy) = (next.0[4] - old.0[4], next.0[5] - old.0[5]);
        if let Some((px, py)) = delta {
            if (dx - px).abs() > 1e-9 || (dy - py).abs() > 1e-9 {
                return None;
            }
        } else {
            delta = Some((dx, dy));
        }
    }
    let (dx, dy) = delta?;
    let (sx, sy) = (dx * zoom, dy * zoom);
    let (rx, ry) = (sx.round(), sy.round());
    if !sx.is_finite()
        || !sy.is_finite()
        || (sx - rx).abs() > 1e-6
        || (sy - ry).abs() > 1e-6
        || rx.abs() > i32::MAX as f64
        || ry.abs() > i32::MAX as f64
    {
        return None;
    }
    let shift = (rx as i32, ry as i32);
    (shift != (0, 0)).then_some(shift)
}
