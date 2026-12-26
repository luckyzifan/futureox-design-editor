//! Arc-length attributed stroke expansion. Geometry stays in local coordinates until
//! after expansion, so nonuniform transforms affect paths and widths identically.
use crate::{
    math::Point,
    path::Contour,
    scene::{Node, Stroke},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct WidthPoint {
    pub position: f64,
    pub left: f64,
    pub right: f64,
}

pub fn validate(s: &Stroke) -> Result<(), String> {
    if s.side_weights
        .as_deref()
        .is_some_and(|ws| ws.iter().any(|w| !(0. ..=10000.).contains(w)))
    {
        return Err("Invalid border side weights".into());
    }
    if !s.width.is_finite()
        || !(0. ..=10000.).contains(&s.width)
        || !["center", "inside", "outside"].contains(&s.align.as_str())
        || !["butt", "round", "square"].contains(&s.cap.as_str())
        || s.start_cap
            .as_deref()
            .is_some_and(|cap| !["butt", "round", "square"].contains(&cap))
        || s.end_cap
            .as_deref()
            .is_some_and(|cap| !["butt", "round", "square"].contains(&cap))
        || !["miter", "round", "bevel"].contains(&s.join.as_str())
        || !s.miter_limit.is_finite()
        || !(1. ..=MITER_LIMIT_MAX).contains(&s.miter_limit)
    {
        return Err("Invalid stroke parameters".into());
    }
    super::pattern(&s.dash)?;
    if !s.dash_offset.is_finite() || s.dash_offset.abs() > 1e7 {
        return Err("Invalid dash offset".into());
    }
    validate_width_profile(&s.width_profile)?;
    Ok(())
}

pub(crate) fn validate_width_profile(ps: &[WidthPoint]) -> Result<(), String> {
    if ps.len() > 512
        || ps.iter().any(|p| {
            !p.position.is_finite()
                || !(0. ..=1.).contains(&p.position)
                || !p.left.is_finite()
                || !(0. ..=4.).contains(&p.left)
                || !p.right.is_finite()
                || !(0. ..=4.).contains(&p.right)
        })
        || ps.windows(2).any(|p| p[1].position - p[0].position < 1e-6)
    {
        return Err(
            "Width profile requires ordered, distinct positions (0–1) and widths (0–4)".into(),
        );
    }
    Ok(())
}

impl Node {
    pub fn validate_strokes(&self) -> Result<(), String> {
        for s in &self.strokes {
            validate(s)?;
        }
        if self.strokes.iter().any(|s| !s.width_profile.is_empty()) {
            if self.kind == "text" {
                return Err("Width profiles require vector outlines; convert text first".into());
            }
            // A branched network has no single arc-length coordinate. Keep the
            // operation explicit instead of silently choosing one branch order.
            if let Some(g) = &self.network {
                let mut degree = std::collections::HashMap::new();
                for e in &g.edges {
                    for id in [&e.from, &e.to] {
                        let d = degree.entry(id).or_insert(0);
                        *d += 1;
                        if *d > 2 {
                            return Err("Width profiles require unbranched paths".into());
                        }
                    }
                }
            }
            let path = self.stroke_profile_path()?;
            if path
                .commands
                .iter()
                .any(|c| matches!(c, crate::path::Command::Close))
            {
                for s in &self.strokes {
                    validate_seam(&s.width_profile)?;
                }
            }
        }
        Ok(())
    }
}

pub(crate) fn validate_seam(ps: &[WidthPoint]) -> Result<(), String> {
    if let (Some(a), Some(b)) = (ps.first(), ps.last())
        && a.position == 0.
        && b.position == 1.
        && ((a.left - b.left).abs() > 1e-9 || (a.right - b.right).abs() > 1e-9)
    {
        return Err("Closed stroke profile must have matching widths at 0 and 1".into());
    }
    Ok(())
}

/// FIG and SVG both use 4 when the file omits a miter limit.
pub const MITER_LIMIT_MAX: f64 = 1000.;

pub fn default_miter_limit() -> f64 {
    4.
}

pub fn is_default_miter_limit(value: &f64) -> bool {
    *value == 4.
}

/// Scale applied to [`maximum_width`] for bounds padding. Values at or below
/// the historical cap of 4 keep that exact factor so existing culling stays
/// bit-identical. A sharper authored miter or an open arrow marker needs extra
/// reach (45° arrow arms extend `3 * sqrt(2) * w` plus half-width butt-cap
/// corners, ~4.272 * w, safely enclosed by 4.75 * w).
pub fn allowance_scale(s: &Stroke) -> f64 {
    let miter = if s.join == "miter" && s.miter_limit > 4. {
        s.miter_limit
    } else {
        4.
    };
    if matches!(s.start_marker, super::Marker::Arrow)
        || matches!(s.end_marker, super::Marker::Arrow)
    {
        miter.max(4.75)
    } else {
        miter
    }
}

pub fn maximum_width(s: &Stroke) -> f64 {
    s.width
        * if s.width_profile.is_empty() {
            1.
        } else {
            s.width_profile
                .iter()
                .map(|p| p.left.max(p.right))
                .fold(0., f64::max)
        }
}

#[derive(Serialize)]
pub struct Handle {
    pub index: usize,
    pub contour: usize,
    pub point: Point,
    pub normal: Point,
}

pub fn handles(n: &Node, stroke_index: usize) -> Result<Vec<Handle>, String> {
    n.validate_strokes()?;
    let s = n.strokes.get(stroke_index).ok_or("Missing stroke")?;
    let path = n.stroke_profile_path()?;
    let cs = path.flatten(crate::math::Transform::default(), 0.02)?;
    let mut result = Vec::new();
    for (contour, c) in cs.iter().enumerate() {
        let mut ps = c.points.clone();
        ps.dedup_by(|a, b| (*a - *b).length() < 1e-10);
        if c.closed && ps.len() > 1 {
            ps.push(ps[0]);
        }
        let total: f64 = ps.windows(2).map(|p| (p[1] - p[0]).length()).sum();
        if total < 1e-10 {
            continue;
        }
        for (index, p) in s.width_profile.iter().enumerate() {
            if c.closed && p.position == 1. && s.width_profile[0].position == 0. {
                continue;
            }
            let target = total * p.position;
            let mut at = 0.;
            for pair in ps.windows(2) {
                let length = (pair[1] - pair[0]).length();
                if length < 1e-10 {
                    continue;
                }
                if target <= at + length + 1e-9 {
                    result.push(Handle {
                        index,
                        contour,
                        point: pair[0].lerp(pair[1], ((target - at) / length).clamp(0., 1.)),
                        normal: (pair[1] - pair[0]).normal(),
                    });
                    // Repeated subpaths share the same profile controls. Bound
                    // the overlay without limiting the rendered document.
                    if result.len() == 4096 {
                        return Ok(result);
                    }
                    break;
                }
                at += length;
            }
        }
    }
    Ok(result)
}

fn widths(ps: &[WidthPoint], t: f64, closed: bool) -> (f64, f64) {
    let i = ps.partition_point(|p| p.position <= t);
    let first = ps[0];
    let last = ps[ps.len() - 1];
    let (a, b) = if i == 0 {
        if !closed {
            return (first.left, first.right);
        }
        (
            WidthPoint {
                position: last.position - 1.,
                ..last
            },
            first,
        )
    } else if i == ps.len() {
        if !closed {
            return (last.left, last.right);
        }
        (
            last,
            WidthPoint {
                position: first.position + 1.,
                ..first
            },
        )
    } else {
        (ps[i - 1], ps[i])
    };
    let f = if b.position - a.position <= 1e-12 {
        0.
    } else {
        ((t - a.position) / (b.position - a.position)).clamp(0., 1.)
    };
    (
        a.left + (b.left - a.left) * f,
        a.right + (b.right - a.right) * f,
    )
}

#[derive(Clone, Copy)]
struct Sample {
    p: Point,
    left: f64,
    right: f64,
}
impl Sample {
    fn lerp(self, b: Self, t: f64) -> Self {
        Self {
            p: self.p.lerp(b.p, t),
            left: self.left + (b.left - self.left) * t,
            right: self.right + (b.right - self.right) * t,
        }
    }
}

#[derive(Clone, Copy)]
struct SampleDot {
    sample: Sample,
    tangent: Point,
}

/// Generate positive-winding union primitives, shared by CPU rasterization,
/// GPU stencil/cover, hit testing, and SVG/outline export. `dilation` grows each
/// side for picking; it does not amplify pressure at narrow profile points.
pub fn expand(
    cs: &[Contour],
    s: &Stroke,
    tolerance: f64,
    dilation: f64,
) -> Result<Vec<Contour>, String> {
    expand_with_open_mode(cs, s, tolerance, dilation, false)
}

/// Variant for explicit separate `vectorGeometry` strokes clipped against a
/// non-empty fill outline: keeps `2x` expansion on aligned open centerlines.
pub(crate) fn expand_clipped_to_fill(
    cs: &[Contour],
    s: &Stroke,
    tolerance: f64,
    dilation: f64,
) -> Result<Vec<Contour>, String> {
    expand_with_open_mode(cs, s, tolerance, dilation, true)
}

fn expand_with_open_mode(
    cs: &[Contour],
    s: &Stroke,
    tolerance: f64,
    dilation: f64,
    double_open: bool,
) -> Result<Vec<Contour>, String> {
    validate(s)?;
    // Do not let the shaft pierce a filled marker tip. The marker itself still
    // uses the authored endpoint; only the stroked body is retracted.
    let body = retracted_contours(cs, s);
    let mut result = expand_body(&body, s, tolerance, dilation, double_open)?;
    let mut count = result.iter().map(|c| c.points.len()).sum();
    result.extend(super::markers::expand(
        cs, s, tolerance, dilation, &mut count,
    )?);
    Ok(result)
}

fn marker_back(marker: crate::stroke::Marker, width: f64) -> f64 {
    use crate::stroke::Marker;
    match marker {
        // Triangle base lies at -3w (narrows to shaft width at -0.866w): -2.5w seats flush inside.
        Marker::Triangle => width * 2.5,
        // ReversedTriangle flat base lies at tip 0 (apex at -3w): -1.0w seats flush inside without poking past base.
        Marker::ReversedTriangle => width * 1.0,
        // Arrow is an open 45° chevron meeting at tip (inner miter at -0.707w): -0.5w joins seamlessly.
        Marker::Arrow => width * 0.5,
        // Diamond, Square, and Circle extend to -1.5w behind tip: -1.0w seats flush without seams.
        Marker::Diamond | Marker::Square | Marker::Circle => width * 1.0,
        // Hollow rings carry their ink between -0.75w and -1.5w: end inside the back wall.
        Marker::OpenCircle | Marker::OpenSquare => width * 1.25,
        Marker::Bar | Marker::None => 0.,
    }
}

fn trim_front(points: &mut Vec<Point>, mut amount: f64) {
    while points.len() > 1 && amount > 0. {
        let a = points[0];
        let b = points[1];
        let length = (b - a).length();
        if !length.is_finite() || length <= 1e-12 {
            points.remove(0);
            continue;
        }
        if length > amount {
            let t = amount / length;
            points[0] = a.lerp(b, t);
            return;
        }
        amount -= length;
        points.remove(0);
    }
}

fn trim_back(points: &mut Vec<Point>, mut amount: f64) {
    while points.len() > 1 && amount > 0. {
        let a = *points.last().unwrap();
        let b = points[points.len() - 2];
        let length = (b - a).length();
        if !length.is_finite() || length <= 1e-12 {
            points.pop();
            continue;
        }
        if length > amount {
            let t = amount / length;
            let at = points.len() - 1;
            points[at] = a.lerp(b, t);
            return;
        }
        amount -= length;
        points.pop();
    }
}

fn retracted_contours(cs: &[Contour], s: &Stroke) -> Vec<Contour> {
    if s.start_marker.is_none() && s.end_marker.is_none() {
        return cs.to_vec();
    }
    let mut out = Vec::with_capacity(cs.len());
    for c in cs {
        // End markers have no meaning for closed contours; preserve the stroke body.
        if c.closed {
            out.push(c.clone());
            continue;
        }
        if c.points.len() < 2 {
            continue;
        }
        let mut points = c.points.clone();
        let start_width = s.width * s.width_profile.first().map_or(1., |p| p.left.max(p.right));
        let end_width = s.width * s.width_profile.last().map_or(1., |p| p.left.max(p.right));
        let mut start_trim = marker_back(s.start_marker, start_width);
        let mut end_trim = marker_back(s.end_marker, end_width);
        let total_length: f64 = points.windows(2).map(|w| (w[1] - w[0]).length()).sum();
        if total_length.is_finite() && total_length > 1e-6 {
            let combined = start_trim + end_trim;
            let max_trim = total_length * 0.9;
            if combined > max_trim && combined > 0. {
                let scale = max_trim / combined;
                start_trim *= scale;
                end_trim *= scale;
            }
        }
        trim_front(&mut points, start_trim);
        trim_back(&mut points, end_trim);
        if points.len() >= 2 && (points[0] - *points.last().unwrap()).length() > 1e-12 {
            out.push(Contour {
                points,
                closed: false,
            });
        }
    }
    out
}
fn expand_body(
    cs: &[Contour],
    s: &Stroke,
    tolerance: f64,
    dilation: f64,
    double_open: bool,
) -> Result<Vec<Contour>, String> {
    if !tolerance.is_finite()
        || tolerance <= 0.
        || !dilation.is_finite()
        || !(0. ..=1000.).contains(&dilation)
    {
        return Err("Invalid stroke expansion tolerance".into());
    }
    let has_closed = double_open || cs.iter().any(|c| c.closed);
    let width = s.width
        * if s.align == "center" || !has_closed {
            1.
        } else {
            2.
        };
    let synthesized_profile = s.width_profile.is_empty() && width + dilation * 2. > 20000.;
    let mut uniform;
    let s = if synthesized_profile {
        // Preserve both the large-dilation profile route and the original
        // uniform path's GLOBAL dash budget after converting the representation.
        uniform = s.clone();
        uniform.width_profile.push(WidthPoint {
            position: 0.,
            left: 1.,
            right: 1.,
        });
        &uniform
    } else {
        s
    };
    let pattern = super::pattern(&s.dash)?;
    let mut budget = Budget {
        synthesized_profile,
        ..Budget::default()
    };
    if tolerance >= 1e-6 {
        return expand_geometry(
            cs,
            s,
            tolerance,
            dilation,
            &pattern,
            &mut budget,
            double_open,
        );
    }
    // An absolute short-edge epsilon must not swallow a device-visible segment.
    // Use one exact power-of-two unit change for each ENTIRE contour, including
    // arc lengths, dash phase, width, picking dilation and geometric tolerance.
    // Ordinary inputs take the unchanged path above. Original document limits
    // have already been checked; normalized lengths are not document values.
    let exponent = (-6. - tolerance.log2()).ceil();
    if !exponent.is_finite() || exponent > 1023. {
        return Err("Stroke normalization exceeds numerical range".into());
    }
    let factor = 2f64.powi(exponent as i32);
    let mut normalized = s.clone();
    normalized.width *= factor;
    normalized.dash_offset *= factor;
    let tolerance = tolerance * factor;
    let dilation = dilation * factor;
    let pattern: Vec<_> = pattern.into_iter().map(|v| v * factor).collect();
    // Leave ample headroom for squared/cross-product geometric arithmetic.
    let safe = |v: f64| v.is_finite() && v.abs() <= 1e100;
    if ![
        normalized.width,
        normalized.dash_offset,
        tolerance,
        dilation,
    ]
    .into_iter()
    .all(safe)
        || pattern.iter().any(|v| !safe(*v))
        || !pattern.iter().sum::<f64>().is_finite()
    {
        return Err("Stroke normalization exceeds numerical range".into());
    }
    let mut result = Vec::new();
    for contour in cs {
        let Some(origin) = contour.points.first().copied() else {
            continue;
        };
        if !origin.finite() {
            return Err("Invalid stroke contour point".into());
        }
        let points: Vec<_> = contour
            .points
            .iter()
            .map(|p| (*p - origin) * factor)
            .collect();
        if points.iter().any(|p| !safe(p.x) || !safe(p.y)) {
            return Err("Stroke normalization exceeds numerical range".into());
        }
        let local = Contour {
            points,
            closed: contour.closed,
        };
        let mut output = expand_geometry(
            &[local],
            &normalized,
            tolerance,
            dilation,
            &pattern,
            &mut budget,
            double_open,
        )?;
        for contour in &mut output {
            for point in &mut contour.points {
                *point = *point * (1. / factor) + origin;
                if !point.finite() {
                    return Err("Stroke normalization produced a nonfinite point".into());
                }
            }
        }
        result.extend(output);
    }
    Ok(result)
}

#[derive(Default)]
struct Budget {
    input: usize,
    output: usize,
    dash: usize,
    synthesized_profile: bool,
}
/// Closed contours with zero enclosed area (e.g. 2-vertex closed paths or
/// collinear polygons) cannot subtract an interior half-stroke; keep them at
/// 1x width so outside strokes never render or outline at 2x width (#4951).
fn contour_has_area(c: &Contour) -> bool {
    if !c.closed || c.points.len() < 3 {
        return false;
    }
    let n = c.points.len();
    let mut area2 = 0.0_f64;
    for i in 0..n {
        let a = c.points[i];
        let b = c.points[(i + 1) % n];
        area2 += a.x * b.y - b.x * a.y;
    }
    area2.abs() > 1e-6
}

fn expand_geometry(
    cs: &[Contour],
    s: &Stroke,
    tolerance: f64,
    dilation: f64,
    pattern: &[f64],
    budget: &mut Budget,
    double_open: bool,
) -> Result<Vec<Contour>, String> {
    // With round/square caps, dashes closer than the stroke thickness merge
    // into a continuous line (Ghent 2026.4). Butt caps keep authored gaps.
    let swallowed = s.cap != "butt" && super::dash_gap_swallows_dashes(s.width, pattern);
    let pattern: &[f64] = if swallowed { &[] } else { pattern };
    let double_contour = |c: &Contour| double_open || contour_has_area(c);
    let all_single = cs.iter().all(|c| !double_contour(c));
    let all_double = cs.iter().all(double_contour);
    if s.width_profile.is_empty() {
        if s.align == "center" || all_single || all_double {
            let width = s.width
                * if s.align == "center" || all_single {
                    1.
                } else {
                    2.
                };
            let mut dots = Vec::new();
            let dashed = if s.center_dashes {
                super::dash_centered(cs, pattern, s.dash_offset, &mut budget.dash, &mut dots)?
            } else {
                super::dash_geometry_with_dots(
                    cs,
                    pattern,
                    s.dash_offset,
                    &mut budget.dash,
                    &mut dots,
                )?
            };
            let mut out = super::outline_geometry_ends(
                &dashed,
                width + dilation * 2.,
                super::resolved_start_cap(s),
                super::resolved_end_cap(s),
                &s.join,
                s.miter_limit,
                tolerance,
                &mut budget.output,
            )?;
            super::expand_dash_dots(
                &dots,
                width / 2. + dilation,
                &s.cap,
                tolerance,
                &mut out,
                &mut budget.output,
            )?;
            return Ok(out);
        }
        let mut out = Vec::new();
        for c in cs {
            let width = s.width * if double_contour(c) { 2. } else { 1. };
            let mut dots = Vec::new();
            let dashed = if s.center_dashes {
                super::dash_centered(
                    std::slice::from_ref(c),
                    pattern,
                    s.dash_offset,
                    &mut budget.dash,
                    &mut dots,
                )?
            } else {
                super::dash_geometry_with_dots(
                    std::slice::from_ref(c),
                    pattern,
                    s.dash_offset,
                    &mut budget.dash,
                    &mut dots,
                )?
            };
            out.extend(super::outline_geometry_ends(
                &dashed,
                width + dilation * 2.,
                super::resolved_start_cap(s),
                super::resolved_end_cap(s),
                &s.join,
                s.miter_limit,
                tolerance,
                &mut budget.output,
            )?);
            super::expand_dash_dots(
                &dots,
                width / 2. + dilation,
                &s.cap,
                tolerance,
                &mut out,
                &mut budget.output,
            )?;
        }
        return Ok(out);
    }
    if s.width == 0. {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for c in cs {
        let width = s.width
            * if s.align == "center" || !double_contour(c) {
                1.
            } else {
                2.
            };
        if width == 0. {
            continue;
        }
        if c.closed {
            validate_seam(&s.width_profile)?;
        }
        let mut points = c.points.clone();
        points.dedup_by(|a, b| (*a - *b).length() < 1e-10);
        if c.closed && points.len() > 1 && (points[0] - points[points.len() - 1]).length() < 1e-10 {
            points.pop();
        }
        if points.is_empty() {
            continue;
        }
        if c.closed {
            points.push(points[0]);
        }
        let total: f64 = points.windows(2).map(|p| (p[1] - p[0]).length()).sum();
        let sample = |p, t| {
            let (left, right) = widths(&s.width_profile, t, c.closed);
            Sample {
                p,
                left: left * width / 2. + dilation,
                right: right * width / 2. + dilation,
            }
        };
        let mut samples = vec![sample(points[0], 0.)];
        let mut at = 0.;
        let mut knot = 0;
        for pair in points.windows(2) {
            let len = (pair[1] - pair[0]).length();
            if len < 1e-10 {
                continue;
            }
            let end = at + len;
            while knot < s.width_profile.len() {
                let distance = s.width_profile[knot].position * total;
                if distance >= end - 1e-10 {
                    break;
                }
                knot += 1;
                if distance > at + 1e-10 {
                    samples.push(sample(
                        pair[0].lerp(pair[1], (distance - at) / len),
                        distance / total,
                    ));
                }
            }
            samples.push(sample(pair[1], end / total));
            at = end;
        }
        budget.input += samples.len();
        if budget.input > 100_000 {
            return Err("Width profile subdivision budget exceeded".into());
        }
        let mut local_dash_count = 0;
        let dash_count = if budget.synthesized_profile {
            &mut budget.dash
        } else {
            &mut local_dash_count
        };
        let mut dots = Vec::new();
        let parts = split_dashes(
            &samples,
            c.closed,
            pattern,
            s.dash_offset,
            s.center_dashes,
            dash_count,
            &mut dots,
        )?;
        for (ps, closed) in parts {
            emit(&ps, closed, s, tolerance, &mut out, &mut budget.output)?;
        }
        for dot in dots {
            emit_dot(dot, s, tolerance, &mut out, &mut budget.output)?;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod regression_2684_tests {
    use super::*;
    use crate::scene::Stroke;

    fn bounds_of(contours: &[Contour]) -> (f64, f64, f64, f64) {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for c in contours {
            for p in &c.points {
                min_x = min_x.min(p.x);
                min_y = min_y.min(p.y);
                max_x = max_x.max(p.x);
                max_y = max_y.max(p.y);
            }
        }
        (min_x, min_y, max_x, max_y)
    }

    fn stroke_json(value: serde_json::Value) -> Stroke {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn open_path_inside_and_outside_align_expand_at_1x_center_width_2684() {
        let open = vec![Contour {
            closed: false,
            points: vec![Point::new(0., 50.), Point::new(100., 50.)],
        }];
        let make_stroke = |align: &str| {
            stroke_json(serde_json::json!({
                "visible": true, "width": 10.0, "align": align,
                "cap": "butt", "join": "miter",
                "paint": {"kind": "solid", "color": "#000000"}
            }))
        };
        let center = expand(&open, &make_stroke("center"), 0.01, 0.).unwrap();
        let inside = expand(&open, &make_stroke("inside"), 0.01, 0.).unwrap();
        let outside = expand(&open, &make_stroke("outside"), 0.01, 0.).unwrap();
        for (name, out) in [
            ("center", &center),
            ("inside", &inside),
            ("outside", &outside),
        ] {
            let (min_x, min_y, max_x, max_y) = bounds_of(out);
            assert!((min_x - 0.).abs() < 0.1, "{name} min_x={min_x}");
            assert!((max_x - 100.).abs() < 0.1, "{name} max_x={max_x}");
            assert!((min_y - 45.).abs() < 0.1, "{name} min_y={min_y}");
            assert!((max_y - 55.).abs() < 0.1, "{name} max_y={max_y}");
        }
    }

    #[test]
    fn variable_width_miter_rejects_backward_bowtie_spike_2684() {
        let l_shape = vec![Contour {
            closed: false,
            points: vec![
                Point::new(0., 0.),
                Point::new(100., 0.),
                Point::new(100., 100.),
            ],
        }];
        let acute = vec![Contour {
            closed: false,
            points: vec![
                Point::new(0., 0.),
                Point::new(100., 0.),
                Point::new(20., 40.),
            ],
        }];
        let s = stroke_json(serde_json::json!({
            "visible": true, "width": 20.0, "align": "center",
            "cap": "butt", "join": "miter", "miterLimit": 4.0,
            "paint": {"kind": "solid", "color": "#000000"},
            "widthProfile": [
                {"position": 0.0, "left": 2.0, "right": 2.0},
                {"position": 0.45, "left": 0.1, "right": 0.1},
                {"position": 0.55, "left": 2.5, "right": 2.5},
                {"position": 1.0, "left": 0.1, "right": 0.1}
            ]
        }));
        for (name, cs) in [("90deg", &l_shape), ("acute", &acute)] {
            let out = expand(cs, &s, 0.05, 0.).unwrap();
            assert!(!out.is_empty());
            let (min_x, min_y, max_x, max_y) = bounds_of(&out);
            assert!(
                min_x >= -45. && max_x <= 165. && min_y >= -65. && max_y <= 145.,
                "{name} miter spike blew up bounds: ({min_x}, {min_y})..({max_x}, {max_y})"
            );
        }
    }
}

fn split_dashes(
    samples: &[Sample],
    closed: bool,
    pattern: &[f64],
    offset: f64,
    centered: bool,
    count: &mut usize,
    dots: &mut Vec<SampleDot>,
) -> Result<Vec<(Vec<Sample>, bool)>, String> {
    if centered && !pattern.is_empty() && pattern[0] > 0. {
        if let Some(parts) = split_centered_dashes(samples, closed, pattern, offset, count, dots)? {
            return Ok(parts);
        }
    }
    split_linear_dashes(samples, closed, pattern, offset, count, dots)
}

fn split_centered_dashes(
    samples: &[Sample],
    closed: bool,
    pattern: &[f64],
    offset: f64,
    count: &mut usize,
    dots: &mut Vec<SampleDot>,
) -> Result<Option<Vec<(Vec<Sample>, bool)>>, String> {
    let stripped = closed
        && samples.len() > 1
        && (samples[0].p - samples.last().expect("end").p).length() < 1e-8;
    let ring = if stripped {
        &samples[..samples.len() - 1]
    } else {
        samples
    };
    let points: Vec<Point> = ring.iter().map(|sample| sample.p).collect();
    let Some(spans) = super::corner_index_spans(&points, closed) else {
        return Ok(None);
    };
    let mut result: Vec<(Vec<Sample>, bool)> = Vec::new();
    for span in spans {
        let piece: Vec<Sample> = span.indices.iter().map(|index| ring[*index]).collect();
        let length = piece
            .windows(2)
            .map(|pair| (pair[1].p - pair[0].p).length())
            .sum();
        let end = *piece.last().expect("span end");
        let mut parts = match super::fit_center_span(
            length,
            pattern,
            offset,
            span.start_corner,
            span.end_corner,
        ) {
            super::CenterFit::Solid => vec![(piece, false)],
            super::CenterFit::Pattern(fitted, phase) => {
                if fitted.iter().all(|value| *value <= 1e-12) {
                    vec![(piece, false)]
                } else {
                    split_linear_dashes(&piece, false, &fitted, phase, count, dots)?
                }
            }
        };
        if span.end_corner {
            if let Some((last, _)) = parts.last_mut() {
                if last
                    .last()
                    .is_some_and(|sample| (sample.p - end.p).length() < 1e-4)
                {
                    *last.last_mut().expect("end") = end;
                }
            }
        }
        merge_sample_runs(&mut result, parts);
    }
    if closed {
        merge_closed_samples(&mut result);
    }
    Ok(Some(result))
}

fn merge_sample_runs(parts: &mut Vec<(Vec<Sample>, bool)>, mut incoming: Vec<(Vec<Sample>, bool)>) {
    let touch = parts
        .last()
        .zip(incoming.first())
        .is_some_and(|(prev, first)| {
            prev.0.len() > 1
                && first.0.len() > 1
                && prev
                    .0
                    .last()
                    .zip(first.0.first())
                    .is_some_and(|(a, b)| (a.p - b.p).length() < 1e-4)
        });
    if touch {
        let (mut head, _) = incoming.remove(0);
        let prev = &mut parts.last_mut().expect("previous dash").0;
        *prev.last_mut().expect("end") = head[0];
        prev.extend(head.drain(1..));
    }
    parts.extend(incoming);
}

fn merge_closed_samples(parts: &mut Vec<(Vec<Sample>, bool)>) {
    if parts.is_empty() {
        return;
    }
    if parts.len() == 1 {
        let (samples, closed) = &mut parts[0];
        if samples.len() > 2 && (samples[0].p - samples.last().expect("end").p).length() < 1e-4 {
            samples.pop();
            *closed = true;
        }
        return;
    }
    let start = parts[0].0[0];
    let end = *parts.last().expect("last").0.last().expect("end");
    if (start.p - end.p).length() < 1e-4 {
        let (mut tail, _) = parts.pop().expect("tail");
        *tail.last_mut().expect("end") = start;
        tail.extend_from_slice(&parts[0].0[1..]);
        parts[0] = (tail, false);
    }
}

fn split_linear_dashes(
    samples: &[Sample],
    closed: bool,
    pattern: &[f64],
    offset: f64,
    count: &mut usize,
    dots: &mut Vec<SampleDot>,
) -> Result<Vec<(Vec<Sample>, bool)>, String> {
    if pattern.is_empty() {
        let mut ps = samples.to_vec();
        if closed && ps.len() > 1 {
            ps.pop();
        }
        return Ok(vec![(ps, closed)]);
    }
    let mut result: Vec<(Vec<Sample>, bool)> = Vec::new();
    let mut active = Vec::new();
    let (mut phase, mut remaining) = super::dash_start(pattern, offset);
    let mut last_tangent = Point::new(0., 0.);
    for pair in samples.windows(2) {
        let seg_end = pair[1];
        let seg_length = (seg_end.p - pair[0].p).length();
        if seg_length <= 1e-10 {
            continue;
        }
        let tangent = (seg_end.p - pair[0].p) * (1. / seg_length);
        last_tangent = tangent;
        let mut a = pair[0];
        let mut length = seg_length;
        while length > 1e-10 {
            while remaining <= 1e-10 {
                if pattern[phase] > 1e-10 {
                    if phase % 2 == 0 && active.len() > 1 {
                        result.push((std::mem::take(&mut active), false));
                    }
                } else if phase % 2 == 0 {
                    dots.push(SampleDot { sample: a, tangent });
                    *count += 1;
                    if *count > 20_000 {
                        return Err("Dash subdivision budget exceeded".into());
                    }
                }
                phase = (phase + 1) % pattern.len();
                remaining = pattern[phase];
            }
            let take = remaining.min(length);
            let end = a.lerp(seg_end, take / length);
            if phase % 2 == 0 {
                if active.is_empty() {
                    active.push(a);
                }
                active.push(end);
            }
            *count += 1;
            if *count > 20_000 {
                return Err("Dash subdivision budget exceeded".into());
            }
            a = end;
            length -= take;
            remaining -= take;
        }
    }
    let end_sample = samples.last().copied();
    while remaining <= 1e-10 {
        if pattern[phase] > 1e-10 {
            if phase % 2 == 0 && active.len() > 1 {
                result.push((std::mem::take(&mut active), false));
            }
        } else if phase % 2 == 0 {
            if let Some(sample) = end_sample {
                dots.push(SampleDot {
                    sample,
                    tangent: last_tangent,
                });
                *count += 1;
                if *count > 20_000 {
                    return Err("Dash subdivision budget exceeded".into());
                }
            }
        }
        phase = (phase + 1) % pattern.len();
        remaining = pattern[phase];
    }
    if active.len() > 1 {
        result.push((active, false));
    }
    if closed && !result.is_empty() {
        let first = result[0].0[0].p;
        let last = result.last().unwrap().0.last().unwrap().p;
        if (first - last).length() < 1e-8 {
            if result.len() == 1 {
                result[0].0.pop();
                result[0].1 = true;
            } else {
                let mut tail = result.pop().unwrap().0;
                tail.extend_from_slice(&result[0].0[1..]);
                result[0].0 = tail;
            }
        }
    }
    Ok(result)
}

pub(super) fn arc(
    center: Point,
    start: Point,
    sweep: f64,
    tolerance: f64,
) -> Result<Contour, String> {
    let r = (start - center).length();
    let angle = (start.y - center.y).atan2(start.x - center.x);
    let count = super::arc_segments(r, sweep, tolerance)?;
    let mut ps = vec![center];
    ps.extend((0..=count).map(|i| {
        let a = angle + sweep * i as f64 / count as f64;
        center + Point::new(a.cos(), a.sin()) * r
    }));
    Ok(super::polygon(ps))
}

fn emit(
    ps: &[Sample],
    closed: bool,
    s: &Stroke,
    tolerance: f64,
    out: &mut Vec<Contour>,
    count: &mut usize,
) -> Result<(), String> {
    let mut push = |c: Contour| {
        *count += c.points.len();
        if *count > 2_000_000 {
            return Err("Stroke output budget exceeded".to_string());
        }
        out.push(c);
        Ok(())
    };
    if ps.len() < 2 {
        if let Some(p) = ps.first()
            && (super::resolved_start_cap(s) == "round" || super::resolved_end_cap(s) == "round")
        {
            push(super::disk(p.p, (p.left + p.right) / 2., tolerance)?)?;
        }
        return Ok(());
    }
    let edges = if closed { ps.len() } else { ps.len() - 1 };
    for i in 0..edges {
        let a = ps[i];
        let b = ps[(i + 1) % ps.len()];
        let d = b.p - a.p;
        let normal = d.normal();
        push(super::polygon(vec![
            a.p + normal * a.left,
            b.p + normal * b.left,
            b.p - normal * b.right,
            a.p - normal * a.right,
        ]))?;
    }
    for (i, p) in ps.iter().enumerate() {
        if !closed && (i == 0 || i == ps.len() - 1) {
            let other = if i == 0 { ps[1].p } else { ps[i - 1].p };
            let d = other - p.p;
            let inward = d * (1. / d.length().max(1e-10));
            let normal = inward.normal() * if i == 0 { 1. } else { -1. };
            let left = p.p + normal * p.left;
            let right = p.p - normal * p.right;
            let r = (p.left + p.right) / 2.;
            let cap = if i == 0 {
                super::resolved_start_cap(s)
            } else {
                super::resolved_end_cap(s)
            };
            if cap == "round" && r > 0. {
                push(arc(
                    (left + right) * 0.5,
                    left,
                    if i == 0 {
                        std::f64::consts::PI
                    } else {
                        -std::f64::consts::PI
                    },
                    tolerance,
                )?)?;
            } else if cap == "square" {
                push(super::polygon(vec![
                    left,
                    left - inward * r,
                    right - inward * r,
                    right,
                ]))?;
            }
            continue;
        }
        let prev = ps[(i + ps.len() - 1) % ps.len()];
        let next = ps[(i + 1) % ps.len()];
        let a = p.p - prev.p;
        let b = next.p - p.p;
        let a = a * (1. / a.length().max(1e-10));
        let b = b * (1. / b.length().max(1e-10));
        let turn = a.cross(b);
        if turn.abs() < 1e-10 && a.dot(b) > 0. {
            continue;
        }
        if turn.abs() < 1e-10 && a.dot(b) < 0. {
            if s.join == "round" {
                // At a reversal both sides become exterior; choosing just the
                // right radius clips an asymmetric cusp.
                push(super::disk(p.p, p.left.max(p.right), tolerance)?)?;
            }
            continue;
        }
        let sign = if turn >= 0. { -1. } else { 1. };
        let (r, prev_r, next_r) = if sign > 0. {
            (p.left, prev.left, next.left)
        } else {
            (p.right, prev.right, next.right)
        };
        let left = p.p + a.normal() * (r * sign);
        let right = p.p + b.normal() * (r * sign);
        if s.join == "round" && r > 0. {
            let sweep = if turn.abs() < 1e-10 {
                std::f64::consts::PI
            } else {
                turn.atan2(a.dot(b))
            };
            push(arc(p.p, left, sweep, tolerance)?)?;
        } else {
            let mut poly = vec![p.p, left];
            if s.join == "miter" && r > 0. {
                // Intersect the actual tapered offset edges, not parallel lines
                // at constant radius. Require a forward ray intersection
                // (t >= 0, u <= 0) so diverging tapers fall back to bevel
                // instead of emitting a backward bow-tie spike.
                let da = left - (prev.p + a.normal() * (prev_r * sign));
                let db = next.p + b.normal() * (next_r * sign) - right;
                let cross = da.cross(db);
                if cross.abs() > 1e-12 {
                    let diff = right - left;
                    let t = diff.cross(db) / cross;
                    let u = diff.cross(da) / cross;
                    if t >= 0. && u <= 0. {
                        let m = left + da * t;
                        if m.finite() && (m - p.p).length() <= r * s.miter_limit {
                            poly.push(m);
                        }
                    }
                }
            }
            poly.push(right);
            push(super::polygon(poly))?;
        }
    }
    Ok(())
}

fn emit_dot(
    dot: SampleDot,
    s: &Stroke,
    tolerance: f64,
    out: &mut Vec<Contour>,
    count: &mut usize,
) -> Result<(), String> {
    let r = (dot.sample.left + dot.sample.right) / 2.;
    if r <= 0. || (s.cap != "round" && s.cap != "square") {
        return Ok(());
    }
    let shape = if s.cap == "round" {
        super::disk(dot.sample.p, r, tolerance)?
    } else {
        let tangent_length = dot.tangent.length();
        let tangent = if tangent_length > 1e-10 {
            dot.tangent * (1. / tangent_length)
        } else {
            Point::new(1., 0.)
        };
        let along = tangent * r;
        let normal = tangent.normal();
        super::polygon(vec![
            dot.sample.p + along + normal * dot.sample.left,
            dot.sample.p - along + normal * dot.sample.left,
            dot.sample.p - along - normal * dot.sample.right,
            dot.sample.p + along - normal * dot.sample.right,
        ])
    };
    *count += shape.points.len();
    if *count > 2_000_000 {
        return Err("Stroke output budget exceeded".into());
    }
    out.push(shape);
    Ok(())
}

#[cfg(test)]
mod r5_marker_tests {
    use super::*;
    use crate::path::winding;
    use crate::scene::{Paint, Stroke};
    use crate::stroke::Marker;

    fn stroked_line(len: f64, width: f64, start: Marker, end: Marker) -> Vec<Contour> {
        let s = Stroke {
            id: "s".into(),
            paint: Paint::blank("solid"),
            width,
            align: "center".into(),
            cap: "butt".into(),
            start_cap: None,
            end_cap: None,
            join: "miter".into(),
            miter_limit: 4.,
            dash: String::new(),
            dash_offset: 0.,
            center_dashes: false,
            visible: true,
            width_profile: Vec::new(),
            start_marker: start,
            end_marker: end,
            side_weights: None,
            stroke_side: None,
        };
        let line = Contour {
            points: vec![Point::new(0., 0.), Point::new(len, 0.)],
            closed: false,
        };
        expand(&[line], &s, 0.05, 0.).unwrap()
    }

    #[test]
    fn r5_4584_arrow_diamond_square_markers_connect_continuously_without_air_gap() {
        for marker in [
            Marker::Arrow,
            Marker::Diamond,
            Marker::Square,
            Marker::Circle,
            Marker::Triangle,
            Marker::ReversedTriangle,
            Marker::OpenCircle,
            Marker::OpenSquare,
        ] {
            let cs = stroked_line(120., 10., Marker::None, marker);
            // A 10px stroke has an open marker of radius 15 and wall
            // thickness 7.5, centered on the endpoint at x=120. The shaft
            // must meet the back wall without filling the opening.
            let hollow = matches!(marker, Marker::OpenCircle | Marker::OpenSquare);
            let last = if hollow { 112 } else { 119 };
            for x in 10..=last {
                let hit = winding(Point::new(x as f64, 0.), &cs);
                assert_ne!(hit, 0, "marker {marker:?} has air gap at x={x}");
            }
            if hollow {
                for x in 113..=127 {
                    assert_eq!(
                        winding(Point::new(x as f64, 0.), &cs),
                        0,
                        "{marker:?} filled at {x}"
                    );
                }
                for x in 128..=134 {
                    assert_ne!(
                        winding(Point::new(x as f64, 0.), &cs),
                        0,
                        "{marker:?} missing wall at {x}"
                    );
                }
            }
        }
    }

    #[test]
    fn r5_4584_short_double_marker_line_preserves_shaft_and_svg_marker_viewbox_unclipped() {
        let cs = stroked_line(50., 10., Marker::Arrow, Marker::Arrow);
        assert_ne!(
            winding(Point::new(25., 0.), &cs),
            0,
            "50px double-Arrow line must keep shaft at midpoint"
        );
        let short_tri = stroked_line(30., 10., Marker::Triangle, Marker::Triangle);
        assert_ne!(
            winding(Point::new(15., 0.), &short_tri),
            0,
            "30px double-Triangle line must keep midpoint ink"
        );

        let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 16,
            "id": "svg-markers",
            "name": "SVG Markers",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["l"]}],
            "nodes": {
                "l": {
                    "id": "l", "kind": "line", "width": 100., "height": 0.,
                    "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 4., "endMarker": "circle", "startMarker": "diamond"}]
                }
            }
        }))
        .unwrap();
        let svg = crate::svg_export::export_svg(&doc, "p").unwrap();
        assert!(
            svg.contains("viewBox=\"-3.5 -2 5.5 4\""),
            "marker viewBox must cover positive X half"
        );
        assert!(
            svg.contains("overflow=\"visible\""),
            "marker must set overflow=visible"
        );
    }
}
