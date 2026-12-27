use super::{Document, Transform, bounds_rect, union_box};
use crate::path::Contour;

pub(super) type StrokeParts = [Vec<[f64; 4]>; 2];

pub(super) struct LeafFootprint {
    pub bounds: [[f64; 4]; 2],
    pub parts: Option<StrokeParts>,
}

pub(super) fn is_text_paint(node: &super::Node) -> bool {
    node.kind == "text" || (node.kind == "group" && node.derived_text_paint)
}

/// A rigidly posed, plain text fill uses the same shaped outline as the
/// analytic compiler. The layout box can include large unpainted advances.
/// Never substitute the box for unavailable glyphs or clip overhanging ink.
pub(super) fn outlined_leaf_pose_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    next: Transform,
    zoom: f64,
    fonts: &super::Fonts,
) -> Option<LeafFootprint> {
    let node = doc.nodes.get(id)?;
    if !is_text_paint(node) {
        return outlined_stroke_pose_bounds(doc, parents, id, next, zoom);
    }
    if node.text.is_empty()
        || node.text_path.is_some()
        || node.blend != "normal"
        || node.path_offset != 0.
        || node.vector_brush.is_some()
        || node.derived_path.is_some()
        || node.strokes.iter().any(|s| s.visible)
        || !(0.5..=64.).contains(&zoom)
    {
        return None;
    }
    // Rich text is materialized as a private group of positioned vector
    // spans. Use those exact paths (including each local baseline shift).
    // An authored group cannot assert derived_text_paint on the wire.
    let mut spans = Vec::new();
    if node.derived_text_paint {
        if !(1..=256).contains(&node.children.len()) || node.boolean_operation.is_some() {
            return None;
        }
        for id in &node.children {
            let child = doc.nodes.get(id)?;
            if child.kind != "vector"
                || child.mask
                || child.clip
                || !child.children.is_empty()
                || child.vector_brush.is_some()
                || child.path_offset != 0.
                || child.strokes.iter().any(|s| s.visible)
                || child.effects.iter().any(|e| e.visible)
                || child.fills.iter().any(|p| p.visible && p.kind != "solid")
            {
                return None;
            }
            spans.push((child.derived_path.clone()?, child.transform));
        }
    } else {
        spans.push((fonts.node_path_shared(node).ok()?, Transform::default()));
    }
    let ancestors: Vec<_> = parents.ancestors(id).collect();
    let mut matrix = Transform::default();
    for ancestor in ancestors.into_iter().rev() {
        matrix = matrix.concat(doc.nodes.get(ancestor)?.transform);
    }
    let bounds = |pose| {
        let world = matrix.concat(pose);
        let mut rect = EMPTY;
        // Include the analytic AA fringe, sample neighbours and tile gutter.
        let pad = 4. / zoom;
        for (path, offset) in &spans {
            let b = crate::bounds::path_bounds(path, world.concat(*offset))?;
            union_box(
                &mut rect,
                [
                    b.x - pad,
                    b.y - pad,
                    b.x + b.width + pad,
                    b.y + b.height + pad,
                ],
            );
        }
        rect.iter()
            .all(|v| v.is_finite() && v.abs() * zoom <= 8_000_000.)
            .then_some(rect)
    };
    Some(LeafFootprint {
        bounds: [bounds(node.transform)?, bounds(next)?],
        parts: None,
    })
}

/// Compute the actual outlined ink with the same device-scale tolerance as
/// the analytic tile compiler. The authored miter limit is only a ceiling.
pub(super) fn outlined_stroke_pose_bounds(
    doc: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    next: Transform,
    native_zoom: f64,
) -> Option<LeafFootprint> {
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
    Some(LeafFootprint {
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
