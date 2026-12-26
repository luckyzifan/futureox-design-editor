use super::{Document, Transform, bounds_rect, union_box};
use crate::path::Contour;

pub(super) type StrokeParts = [Vec<[f64; 4]>; 2];

pub(super) struct StrokeFootprint {
    pub bounds: [[f64; 4]; 2],
    pub parts: Option<StrokeParts>,
}

/// Compute the actual outlined ink with the same device-scale tolerance as
/// the analytic tile compiler. The authored miter limit is only a ceiling.
pub(super) fn outlined_stroke_pose_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    next: Transform,
    native_zoom: f64,
) -> Option<StrokeFootprint> {
    let node = doc.nodes.get(id)?;
    let mut strokes = node
        .strokes
        .iter()
        .filter(|s| crate::individual_stroke::stroke_has_ink(node, s));
    let stroke = strokes.next()?;
    if strokes.next().is_some()
        || node.fills.iter().any(|p| p.visible)
        || node.blend != "normal"
        || node.clip
        || node.derived_path.is_some()
        || node.vector_brush.is_some()
        || node.dynamic_stroke.is_some()
        || node.path_offset != 0.
        || node
            .network
            .as_ref()
            .is_none_or(|network| crate::stroke::has_zero_seam_edge(network))
        || crate::individual_stroke::weights_for(node, stroke).is_some()
        || stroke.paint.kind != "solid"
        || stroke.align != "center"
        || !crate::stroke::uniform_translation_caps(stroke)
        || !matches!(stroke.join.as_str(), "miter" | "bevel")
        || !stroke.dash.is_empty()
        || !stroke.width_profile.is_empty()
        || !stroke.start_marker.is_none()
        || !stroke.end_marker.is_none()
        || !(0. ..=128.).contains(&stroke.width)
    {
        return None;
    }
    let (_, path) = node.paths().ok()?;
    if path.commands.len() > 32 {
        return None;
    }
    let ancestors: Vec<_> = parents.ancestors(id).collect();
    let mut matrix = Transform::default();
    let mut device = Transform([native_zoom, 0., 0., native_zoom, 0., 0.]);
    for id in ancestors.iter().rev() {
        let transform = doc.nodes.get(*id)?.transform;
        matrix = matrix.concat(transform);
        device = device.concat(transform);
    }
    let outline_at = |scale: f64| {
        if !(0.125..=64.).contains(&scale) {
            return None;
        }
        let tolerance = 0.125 / scale;
        // Use the renderer's endpoint tangents and joins, including its
        // polyline fallback. Re-flattening first can tilt a curved butt cap.
        crate::stroke::expand_path(&path, stroke, tolerance, tolerance, 0.).ok()
    };
    let scale = device.concat(node.transform).max_scale();
    let outline = outline_at(scale)?;
    let bounds = |transform| {
        let next_scale = device.concat(transform).max_scale();
        let changed;
        let outline = if next_scale == scale {
            &outline
        } else {
            changed = outline_at(next_scale)?;
            &changed
        };
        let m = matrix.concat(transform);
        let mut b = EMPTY;
        for point in outline.iter().flat_map(|c| c.points.iter()) {
            let p = m.point(*point);
            if !p.finite() {
                return None;
            }
            union_box(&mut b, [p.x - 2., p.y - 2., p.x + 2., p.y + 2.]);
        }
        if !b.iter().all(|v| v.is_finite() && v.abs() <= 1_000_000.) {
            return None;
        }
        Some((b, stroke_parts(outline, m, b, native_zoom)))
    };
    let (old, from) = bounds(node.transform)?;
    let (new, to) = bounds(next)?;
    Some(StrokeFootprint {
        bounds: [old, new],
        parts: from.zip(to).map(|(a, b)| [a, b]),
    })
}

const EMPTY: [f64; 4] = [
    f64::INFINITY,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
];

/// A contour's whole polygon lies within its vertex bounds. Group complete
/// polygons along the longer axis, never splitting a cap, fill or miter.
/// The maximum per pose keeps a two-pose repair within the 32-rect limit.
fn stroke_parts(
    outline: &[Contour],
    matrix: Transform,
    b: [f64; 4],
    zoom: f64,
) -> Option<Vec<[f64; 4]>> {
    const BINS: usize = 16;
    if !(32. ..=64.).contains(&zoom)
        || !(2..=4096).contains(&outline.len())
        || b.iter().any(|v| v.abs() * zoom > 8_000_000.)
    {
        return None;
    }
    let axis = usize::from(b[3] - b[1] > b[2] - b[0]);
    let span = b[axis + 2] - b[axis];
    if (span - 4.) * zoom < 512. {
        return None;
    }
    // The analytic stroke program expands one device pixel. Keep four
    // pixels for rounding, sample neighbours and the canonical tile gutter.
    let pad = 4. / zoom;
    let mut bins = [EMPTY; BINS];
    for contour in outline {
        let mut bounds = EMPTY;
        for &point in &contour.points {
            let p = matrix.point(point);
            union_box(&mut bounds, [p.x - pad, p.y - pad, p.x + pad, p.y + pad]);
        }
        if !bounds[axis].is_finite() {
            return None;
        }
        let center = (bounds[axis] + bounds[axis + 2]) * 0.5;
        let index = ((center - b[axis]) / span * BINS as f64) as usize;
        union_box(&mut bins[index.min(BINS - 1)], bounds);
    }
    Some(
        bins.into_iter()
            .filter(|r| r[0].is_finite())
            .map(bounds_rect)
            .collect(),
    )
}
