use super::{Document, Transform, union_box};

/// Compute the actual outlined ink with the same device-scale tolerance as
/// the analytic tile compiler. The authored miter limit is only a ceiling.
pub(super) fn outlined_stroke_pose_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    next: Transform,
    native_zoom: f64,
) -> Option<[[f64; 4]; 2]> {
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
        let lines = path.flatten(Transform::default(), tolerance).ok()?;
        crate::stroke::expand(&lines, stroke, tolerance, 0.).ok()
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
        let mut b = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for point in outline.iter().flat_map(|c| c.points.iter()) {
            let p = m.point(*point);
            if !p.finite() {
                return None;
            }
            union_box(&mut b, [p.x - 2., p.y - 2., p.x + 2., p.y + 2.]);
        }
        b.iter()
            .all(|v| v.is_finite() && v.abs() <= 1_000_000.)
            .then_some(b)
    };
    Some([bounds(node.transform)?, bounds(next)?])
}
