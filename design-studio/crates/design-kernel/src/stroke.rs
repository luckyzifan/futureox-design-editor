use crate::{
    math::Point,
    path::{Contour, area},
};
mod curve_tangents;
pub(crate) use curve_tangents::{expand_path, expand_path_clipped_to_fill, expand_path_split_open};
mod markers;
pub use markers::{Marker, has_markers};
mod profile;
pub use profile::{
    MITER_LIMIT_MAX, WidthPoint, allowance_scale, default_miter_limit, expand, handles,
    is_default_miter_limit, maximum_width, validate,
};
pub(crate) use profile::{expand_clipped_to_fill, validate_seam, validate_width_profile};
pub(crate) fn polygon(mut points: Vec<Point>) -> Contour {
    if area(&points) < 0. {
        points.reverse();
    }
    Contour {
        points,
        closed: true,
    }
}
// Sagitta bound in the caller's coordinate space. Never silently clamp the
// segment count: that turns a subpixel request into visible high-zoom facets.
fn arc_segments(radius: f64, sweep: f64, tolerance: f64) -> Result<usize, String> {
    if !radius.is_finite() || !sweep.is_finite() || !tolerance.is_finite() || tolerance <= 0. {
        return Err("Invalid stroke arc tolerance".into());
    }
    let step = if radius <= tolerance {
        std::f64::consts::PI
    } else {
        // Equivalent to 2*acos(1-t/r), without cancellation for small t/r.
        4. * (0.5 * tolerance / radius).sqrt().asin()
    };
    let count = (sweep.abs() / step).ceil().max(1.);
    if !count.is_finite() || count > 131072. {
        return Err("Stroke arc subdivision budget exceeded".into());
    }
    Ok(count as usize)
}
pub(crate) fn disk(p: Point, r: f64, tolerance: f64) -> Result<Contour, String> {
    let segments = arc_segments(r, std::f64::consts::TAU, tolerance)?.max(12);
    Ok(polygon(
        (0..segments)
            .map(|i| {
                let a = i as f64 * std::f64::consts::TAU / segments as f64;
                p + Point::new(a.cos(), a.sin()) * r
            })
            .collect(),
    ))
}
pub(super) fn pattern(pattern: &str) -> Result<Vec<f64>, String> {
    if pattern.len() > 1000 {
        return Err("Dash pattern budget exceeded".into());
    }
    let mut pattern = pattern
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .map(|v| {
            v.parse::<f64>()
                .map_err(|_| "Invalid dash pattern".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    if pattern
        .iter()
        .any(|v| !v.is_finite() || *v < 0. || (*v > 0. && *v < 1e-6) || *v > 1e7)
    {
        return Err("Invalid dash length".into());
    }
    if pattern.is_empty() || pattern.iter().all(|v| *v == 0.) {
        return Ok(Vec::new());
    }
    if pattern.len() % 2 == 1 {
        pattern.extend(pattern.clone());
    }
    Ok(pattern)
}
pub fn dash(cs: &[Contour], values: &str) -> Result<Vec<Contour>, String> {
    dash_with_offset(cs, values, 0.)
}
/// A legal zero-length on-dash segment. Caps decide whether it paints a dot;
/// the tangent keeps square caps aligned with the path direction.
#[derive(Clone, Copy, Debug)]
pub(crate) struct DashDot {
    pub at: Point,
    pub tangent: Point,
}

/// Only collapse a whole period when every gap is narrower than the
/// stroke. A short gap cannot make a different long gap disappear, even
/// when one of the painted segments is a zero-length cap dot.
pub(crate) fn dash_gap_swallows_dashes(width: f64, pattern: &[f64]) -> bool {
    if !width.is_finite() || width <= 0. || pattern.len() < 2 {
        return false;
    }
    pattern.iter().skip(1).step_by(2).all(|&gap| gap < width)
}

pub(crate) fn dash_for_stroke(
    cs: &[Contour],
    s: &crate::scene::Stroke,
) -> Result<(Vec<Contour>, Vec<DashDot>), String> {
    let pat = pattern(&s.dash)?;
    if pat.is_empty() {
        return Ok((cs.to_vec(), Vec::new()));
    }
    if s.cap != "butt" && dash_gap_swallows_dashes(s.width, &pat) {
        return Ok((cs.to_vec(), Vec::new()));
    }
    let mut count = 0usize;
    let mut dots = Vec::new();
    let dashed = if s.center_dashes {
        dash_centered(cs, &pat, s.dash_offset, &mut count, &mut dots)?
    } else {
        dash_geometry_with_dots(cs, &pat, s.dash_offset, &mut count, &mut dots)?
    };
    Ok((dashed, dots))
}

/// SVG dash offset consumes distance into the repeated, even-length pattern.
/// Callers pass a validated nonempty pattern containing a positive length.
/// Exact phase boundaries keep the phase that starts there, including
/// zero-length phases, so `offset = 0` does not skip a leading `0` dash.
pub(super) fn dash_start(pattern: &[f64], offset: f64) -> (usize, f64) {
    let mut distance = offset.rem_euclid(pattern.iter().sum());
    let mut phase = 0;
    while distance > 0. {
        let len = pattern[phase];
        if distance < len {
            return (phase, len - distance);
        }
        if distance == len {
            phase = (phase + 1) % pattern.len();
            return (phase, pattern[phase]);
        }
        distance -= len;
        phase = (phase + 1) % pattern.len();
    }
    (phase, pattern[phase])
}
pub fn dash_with_offset(cs: &[Contour], values: &str, offset: f64) -> Result<Vec<Contour>, String> {
    if !offset.is_finite() || offset.abs() > 1e7 {
        return Err("Invalid dash offset".into());
    }
    let pattern = pattern(values)?;
    dash_geometry(cs, &pattern, offset, &mut 0)
}
// Lengths are already validated in document units by the public entry point.
pub(super) fn dash_geometry(
    cs: &[Contour],
    pattern: &[f64],
    offset: f64,
    count: &mut usize,
) -> Result<Vec<Contour>, String> {
    let mut dots = Vec::new();
    dash_geometry_with_dots(cs, pattern, offset, count, &mut dots)
}
// Lengths are already validated in document units by the public entry point.
pub(super) fn dash_geometry_with_dots(
    cs: &[Contour],
    pattern: &[f64],
    offset: f64,
    count: &mut usize,
    dots: &mut Vec<DashDot>,
) -> Result<Vec<Contour>, String> {
    if pattern.is_empty() {
        return Ok(cs.to_vec());
    }
    let mut out = Vec::new();
    for c in cs {
        let mut points = c.points.clone();
        if points.is_empty() {
            continue;
        }
        if c.closed {
            points.push(points[0]);
        }
        let (mut phase, mut remaining) = dash_start(pattern, offset);
        let mut active = Vec::new();
        let mut parts = Vec::new();
        let mut last_tangent = Point::new(0., 0.);
        for pair in points.windows(2) {
            let seg_end = pair[1];
            let seg_length = (seg_end - pair[0]).length();
            if seg_length <= 1e-10 {
                continue;
            }
            let tangent = (seg_end - pair[0]) * (1. / seg_length);
            last_tangent = tangent;
            let mut a = pair[0];
            let mut length = seg_length;
            while length > 1e-10 {
                while remaining <= 1e-10 {
                    if pattern[phase] > 1e-10 {
                        if phase % 2 == 0 && active.len() > 1 {
                            parts.push(Contour {
                                points: std::mem::take(&mut active),
                                closed: false,
                            });
                        }
                    } else if phase % 2 == 0 {
                        dots.push(DashDot { at: a, tangent });
                        *count += 1;
                        if *count > 20000 {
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
                if *count > 20000 {
                    return Err("Dash subdivision budget exceeded".into());
                }
                a = end;
                length -= take;
                remaining -= take;
            }
        }
        let end_point = points.last().copied().unwrap_or(Point::new(0., 0.));
        while remaining <= 1e-10 {
            if pattern[phase] > 1e-10 {
                if phase % 2 == 0 && active.len() > 1 {
                    parts.push(Contour {
                        points: std::mem::take(&mut active),
                        closed: false,
                    });
                }
            } else if phase % 2 == 0 {
                dots.push(DashDot {
                    at: end_point,
                    tangent: last_tangent,
                });
                *count += 1;
                if *count > 20000 {
                    return Err("Dash subdivision budget exceeded".into());
                }
            }
            phase = (phase + 1) % pattern.len();
            remaining = pattern[phase];
        }
        if active.len() > 1 {
            parts.push(Contour {
                points: active,
                closed: false,
            });
        }
        if c.closed && parts.len() > 1 {
            let first = parts[0].points[0];
            let last = *parts.last().expect("parts").points.last().expect("points");
            if (first - last).length() < 1e-8 {
                let mut tail = parts.pop().expect("tail");
                tail.points.extend_from_slice(&parts[0].points[1..]);
                parts[0] = tail;
            }
        }
        out.extend(parts);
    }
    Ok(out)
}

/// Materialize zero-length on-dashes as their round or square end caps.
/// Butt caps stay invisible; radius already includes normalization and dilation.
pub(super) fn expand_dash_dots(
    dots: &[DashDot],
    radius: f64,
    cap: &str,
    tolerance: f64,
    out: &mut Vec<Contour>,
    output_points: &mut usize,
) -> Result<(), String> {
    if radius <= 0. || (cap != "round" && cap != "square") {
        return Ok(());
    }
    for dot in dots {
        let shape = if cap == "round" {
            disk(dot.at, radius, tolerance)?
        } else {
            let tangent_length = dot.tangent.length();
            let tangent = if tangent_length > 1e-10 {
                dot.tangent * (1. / tangent_length)
            } else {
                Point::new(1., 0.)
            };
            let along = tangent * radius;
            let normal = tangent.normal() * radius;
            polygon(vec![
                dot.at + along + normal,
                dot.at - along + normal,
                dot.at - along - normal,
                dot.at + along - normal,
            ])
        };
        *output_points += shape.points.len();
        if *output_points > 2_000_000 {
            return Err("Stroke output budget exceeded".into());
        }
        out.push(shape);
    }
    Ok(())
}

/// Turns at least this sharp are corners for Sketch "center on corners".
/// Flattened samples of a smooth curve stay under it; the control polylines
/// turn 90 degrees.
const SHARP_CORNER: f64 = 20. * std::f64::consts::PI / 180.;

pub(super) struct IndexSpan {
    pub indices: Vec<usize>,
    pub start_corner: bool,
    pub end_corner: bool,
}

fn sharp_turn(prev: Point, at: Point, next: Point) -> bool {
    let incoming = at - prev;
    let outgoing = next - at;
    let incoming_len = incoming.length();
    let outgoing_len = outgoing.length();
    if incoming_len < 1e-8 || outgoing_len < 1e-8 {
        return false;
    }
    let sin_t = incoming.cross(outgoing) / (incoming_len * outgoing_len);
    let cos_t = incoming.dot(outgoing) / (incoming_len * outgoing_len);
    sin_t.atan2(cos_t).abs() >= SHARP_CORNER
}

/// `points` are unique vertices. Closed contours do not repeat the first point.
pub(super) fn corner_index_spans(points: &[Point], closed: bool) -> Option<Vec<IndexSpan>> {
    let n = points.len();
    if n < 2 || (closed && n < 3) {
        return None;
    }
    let mut corners = Vec::new();
    for i in 0..n {
        if !closed && (i == 0 || i + 1 == n) {
            continue;
        }
        let prev = points[(i + n - 1) % n];
        let next = points[(i + 1) % n];
        if sharp_turn(prev, points[i], next) {
            corners.push(i);
        }
    }
    if corners.is_empty() {
        return None;
    }
    let mut spans = Vec::new();
    if !closed {
        let mut anchors = vec![0];
        anchors.extend(corners.iter().copied());
        if *anchors.last().expect("anchor") != n - 1 {
            anchors.push(n - 1);
        }
        for pair in anchors.windows(2) {
            if pair[0] == pair[1] {
                continue;
            }
            spans.push(IndexSpan {
                indices: (pair[0]..=pair[1]).collect(),
                start_corner: corners.binary_search(&pair[0]).is_ok(),
                end_corner: corners.binary_search(&pair[1]).is_ok(),
            });
        }
    } else {
        for i in 0..corners.len() {
            let start = corners[i];
            let end = corners[(i + 1) % corners.len()];
            let mut indices = vec![start];
            let mut at = start;
            for _ in 0..n {
                if at == end && indices.len() > 1 {
                    break;
                }
                at = (at + 1) % n;
                indices.push(at);
                if at == end {
                    break;
                }
            }
            if indices.len() >= 2 {
                spans.push(IndexSpan {
                    indices,
                    start_corner: true,
                    end_corner: true,
                });
            }
        }
    }
    (!spans.is_empty()).then_some(spans)
}

pub(super) enum CenterFit {
    Pattern(Vec<f64>, f64),
    Solid,
}

fn adjusted_gaps(pattern: &[f64], target_period: f64) -> Option<Vec<f64>> {
    if !target_period.is_finite() || target_period <= 0. {
        return None;
    }
    let dashes: f64 = pattern
        .iter()
        .enumerate()
        .filter(|(i, _)| i % 2 == 0)
        .map(|(_, v)| *v)
        .sum();
    let gaps: f64 = pattern
        .iter()
        .enumerate()
        .filter(|(i, _)| i % 2 == 1)
        .map(|(_, v)| *v)
        .sum();
    if target_period + 1e-8 < dashes {
        return None;
    }
    let extra = target_period - dashes;
    let mut out = pattern.to_vec();
    if gaps > 1e-12 {
        let scale = extra / gaps;
        for (i, value) in out.iter_mut().enumerate() {
            if i % 2 == 1 {
                *value *= scale;
            }
        }
    } else if extra > 1e-6 {
        return None;
    }
    out.iter()
        .all(|value| value.is_finite() && *value >= 0.)
        .then_some(out)
}

/// Keep authored dash lengths. Adjust only the gaps so each corner that bounds
/// the span sits at the center of a dash. `user_offset` is the stroke offset.
pub(super) fn fit_center_span(
    length: f64,
    pattern: &[f64],
    user_offset: f64,
    start_corner: bool,
    end_corner: bool,
) -> CenterFit {
    let half = pattern[0] * 0.5;
    let base: f64 = pattern.iter().sum();
    if !(length.is_finite() && base.is_finite()) || base <= 0. || length <= 1e-8 {
        return CenterFit::Solid;
    }
    if start_corner && end_corner {
        let mut periods = (length / base).round().max(1.) as usize;
        loop {
            if let Some(fitted) = adjusted_gaps(pattern, length / periods as f64) {
                return CenterFit::Pattern(fitted, half + user_offset);
            }
            if periods == 1 {
                break;
            }
            periods -= 1;
        }
        return if user_offset == 0. {
            CenterFit::Solid
        } else {
            CenterFit::Pattern(pattern.to_vec(), user_offset)
        };
    }
    if end_corner && !start_corner {
        if length <= half {
            return CenterFit::Pattern(pattern.to_vec(), half - length + user_offset);
        }
        let travel = length - half;
        let mut periods = (travel / base).round().max(1.) as usize;
        loop {
            if let Some(fitted) = adjusted_gaps(pattern, travel / periods as f64) {
                return CenterFit::Pattern(fitted, user_offset);
            }
            if periods == 1 {
                break;
            }
            periods -= 1;
        }
        return CenterFit::Pattern(pattern.to_vec(), half - length + user_offset);
    }
    CenterFit::Pattern(pattern.to_vec(), half + user_offset)
}

fn points_touch(a: Point, b: Point) -> bool {
    (a - b).length() < 1e-4
}

fn merge_dash_parts(parts: &mut Vec<Contour>, mut incoming: Vec<Contour>) {
    let touch = parts
        .last()
        .zip(incoming.first())
        .is_some_and(|(prev, first)| {
            prev.points.len() > 1
                && first.points.len() > 1
                && prev
                    .points
                    .last()
                    .zip(first.points.first())
                    .is_some_and(|(a, b)| points_touch(*a, *b))
        });
    if touch {
        let mut head = incoming.remove(0);
        let prev = parts.last_mut().expect("previous dash");
        *prev.points.last_mut().expect("end") = head.points[0];
        prev.points.extend(head.points.drain(1..));
    }
    parts.extend(incoming);
}

fn merge_closed_dashes(parts: &mut Vec<Contour>) {
    if parts.is_empty() {
        return;
    }
    if parts.len() == 1 {
        let part = &mut parts[0];
        if part.points.len() > 2 && points_touch(part.points[0], *part.points.last().expect("end"))
        {
            part.points.pop();
            part.closed = true;
        }
        return;
    }
    let start = parts[0].points[0];
    let end = *parts.last().expect("last").points.last().expect("end");
    if points_touch(start, end) {
        let mut tail = parts.pop().expect("tail");
        *tail.points.last_mut().expect("end") = start;
        tail.points.extend_from_slice(&parts[0].points[1..]);
        parts[0] = tail;
    }
}

fn snap_span_end(parts: &mut [Contour], end_corner: bool, end: Point) {
    if !end_corner {
        return;
    }
    let Some(last) = parts.last_mut().and_then(|part| part.points.last_mut()) else {
        return;
    };
    if points_touch(*last, end) {
        *last = end;
    }
}

/// Sketch centers a dash on each sharp corner by changing gap size per span.
/// Paths with no sharp corner keep the ordinary phase so a straight dash does
/// not move. Dash lengths, caps and joins are left to the outline step.
pub(super) fn dash_centered(
    cs: &[Contour],
    pattern: &[f64],
    offset: f64,
    count: &mut usize,
    dots: &mut Vec<DashDot>,
) -> Result<Vec<Contour>, String> {
    if pattern.is_empty() || pattern[0] <= 0. {
        return dash_geometry_with_dots(cs, pattern, offset, count, dots);
    }
    let mut out = Vec::new();
    for contour in cs {
        let mut ring = contour.points.clone();
        ring.dedup_by(|a, b| (*a - *b).length() < 1e-10);
        if contour.closed
            && ring.len() > 1
            && (ring[0] - *ring.last().expect("end")).length() < 1e-10
        {
            ring.pop();
        }
        let Some(spans) = corner_index_spans(&ring, contour.closed) else {
            out.extend(dash_geometry_with_dots(
                std::slice::from_ref(contour),
                pattern,
                offset,
                count,
                dots,
            )?);
            continue;
        };
        let mut parts = Vec::new();
        for span in spans {
            let points: Vec<Point> = span.indices.iter().map(|index| ring[*index]).collect();
            let length = points
                .windows(2)
                .map(|pair| (pair[1] - pair[0]).length())
                .sum();
            let piece = Contour {
                points: points.clone(),
                closed: false,
            };
            let mut dashed = match fit_center_span(
                length,
                pattern,
                offset,
                span.start_corner,
                span.end_corner,
            ) {
                CenterFit::Solid => vec![piece],
                CenterFit::Pattern(fitted, phase) => {
                    if fitted.iter().all(|value| *value <= 1e-12) {
                        vec![piece]
                    } else {
                        dash_geometry_with_dots(&[piece], &fitted, phase, count, dots)?
                    }
                }
            };
            snap_span_end(&mut dashed, span.end_corner, *points.last().expect("end"));
            merge_dash_parts(&mut parts, dashed);
        }
        if contour.closed {
            merge_closed_dashes(&mut parts);
        }
        out.extend(parts);
    }
    Ok(out)
}

pub fn outline(
    cs: &[Contour],
    width: f64,
    cap: &str,
    join: &str,
    tolerance: f64,
) -> Result<Vec<Contour>, String> {
    if !width.is_finite() || !(0. ..=20000.).contains(&width) {
        return Err("Invalid stroke width".into());
    }
    outline_geometry(
        cs,
        width,
        cap,
        join,
        default_miter_limit(),
        tolerance,
        &mut 0,
    )
}
pub(crate) fn outline_with_miter_limit(
    cs: &[Contour],
    width: f64,
    cap: &str,
    join: &str,
    miter_limit: f64,
    tolerance: f64,
) -> Result<Vec<Contour>, String> {
    if !width.is_finite() || !(0. ..=20000.).contains(&width) {
        return Err("Invalid stroke width".into());
    }
    let limit = if miter_limit.is_finite() {
        miter_limit.clamp(1., MITER_LIMIT_MAX)
    } else {
        default_miter_limit()
    };
    outline_geometry(cs, width, cap, join, limit, tolerance, &mut 0)
}
// Internal normalized units must not be tested against authored width limits.
/// Independent caps require the complete outline for damage bounds.
pub(crate) fn uniform_translation_caps(s: &crate::scene::Stroke) -> bool {
    s.start_cap.is_none() && s.end_cap.is_none() && matches!(s.cap.as_str(), "butt" | "square")
}

pub(crate) fn resolved_start_cap(s: &crate::scene::Stroke) -> &str {
    s.start_cap.as_deref().unwrap_or(&s.cap)
}
pub(crate) fn resolved_end_cap(s: &crate::scene::Stroke) -> &str {
    s.end_cap.as_deref().unwrap_or(&s.cap)
}
pub(super) fn outline_geometry(
    cs: &[Contour],
    width: f64,
    cap: &str,
    join: &str,
    miter_limit: f64,
    tolerance: f64,
    output_points: &mut usize,
) -> Result<Vec<Contour>, String> {
    outline_geometry_ends(
        cs,
        width,
        cap,
        cap,
        join,
        miter_limit,
        tolerance,
        output_points,
    )
}

pub(super) fn outline_geometry_ends(
    cs: &[Contour],
    width: f64,
    start_cap: &str,
    end_cap: &str,
    join: &str,
    miter_limit: f64,
    tolerance: f64,
    output_points: &mut usize,
) -> Result<Vec<Contour>, String> {
    if width == 0. {
        return Ok(Vec::new());
    }
    let r = width / 2.;
    let mut out = Vec::new();
    let mut push = |contour: Contour| {
        *output_points += contour.points.len();
        if *output_points > 2_000_000 {
            return Err("Stroke output budget exceeded".to_string());
        }
        out.push(contour);
        Ok(())
    };
    for c in cs {
        let mut ps = c.points.clone();
        ps.dedup_by(|a, b| (*a - *b).length() < 1e-10);
        // A closed contour may explicitly repeat its first point. Keeping it
        // gives the two seam vertices a zero-length neighbor, so neither emits
        // the join. Match the profiled-stroke route's closure normalization.
        if c.closed && ps.len() > 1 && (ps[0] - ps[ps.len() - 1]).length() < 1e-10 {
            ps.pop();
        }
        if ps.len() < 2 {
            if (start_cap == "round" || end_cap == "round") && !ps.is_empty() {
                push(disk(ps[0], r, tolerance)?)?;
            }
            continue;
        }
        let edges = if c.closed { ps.len() } else { ps.len() - 1 };
        for i in 0..edges {
            let mut a = ps[i];
            let mut b = ps[(i + 1) % ps.len()];
            let delta = b - a;
            let len = delta.length();
            if len < 1e-10 {
                continue;
            }
            let tangent = delta * (1. / len);
            let normal = tangent.normal() * r;
            if !c.closed && i == 0 && start_cap == "square" {
                a = a - tangent * r;
            }
            if !c.closed && i == edges - 1 && end_cap == "square" {
                b = b + tangent * r;
            }
            push(polygon(vec![
                a + normal,
                b + normal,
                b - normal,
                a - normal,
            ]))?;
        }
        for i in 0..ps.len() {
            let p = ps[i];
            if !c.closed && (i == 0 || i == ps.len() - 1) {
                let cap = if i == 0 { start_cap } else { end_cap };
                if cap == "round" {
                    push(disk(p, r, tolerance)?)?;
                }
                continue;
            }
            let prev = ps[(i + ps.len() - 1) % ps.len()];
            let next = ps[(i + 1) % ps.len()];
            let a = p - prev;
            let b = next - p;
            let a = a * (1. / a.length().max(1e-10));
            let b = b * (1. / b.length().max(1e-10));
            let turn = a.cross(b);
            if turn.abs() < 1e-10 {
                if a.dot(b) < 0. && join == "round" {
                    push(disk(p, r, tolerance)?)?;
                }
                continue;
            }
            let sign = -turn.signum();
            let left = p + a.normal() * (r * sign);
            let right = p + b.normal() * (r * sign);
            if join == "round" {
                // The adjoining segment quads already cover the inner side.
                // Only tessellate the exterior circular sector, not a full
                // disk at every flattened curve vertex. The same sagitta
                // tolerance now scales with the actual turn angle.
                push(profile::arc(p, left, turn.atan2(a.dot(b)), tolerance)?)?;
                continue;
            }
            let mut poly = vec![p, left];
            if join == "miter" {
                let t = (right - left).cross(b) / turn;
                let m = left + a * t;
                // Distance from the centerline vertex to the tip is
                // strokeWidth / (2 * sin(theta/2)), so the SVG limit is
                // `miter_limit * r` with r = strokeWidth / 2.
                if (m - p).length() <= r * miter_limit {
                    poly.push(m);
                }
            }
            poly.push(right);
            push(polygon(poly))?;
        }
    }
    Ok(out)
}

/// True when `network` contains an explicit zero-length straight segment
/// between two distinct coincident vertices (`from != to`, `c1 == None`,
/// `c2 == None`, `pos(from) == pos(to)`). In Figma's VectorNetwork topology,
/// both endpoints have degree >= 2 (so neither receives an open endcap), while
/// the zero-length neighbor has no tangent (so neither emits a corner join).
pub(crate) fn has_zero_seam_edge(network: &crate::scene::Network) -> bool {
    if network.edges.is_empty() {
        return false;
    }
    let vertices: std::collections::HashMap<&str, Point> = network
        .vertices
        .iter()
        .map(|v| (v.id.as_str(), v.point()))
        .collect();
    network.edges.iter().any(|e| {
        e.from != e.to
            && e.c1.is_none()
            && e.c2.is_none()
            && vertices
                .get(e.from.as_str())
                .zip(vertices.get(e.to.as_str()))
                .is_some_and(|(a, b)| *a == *b)
    })
}

pub(crate) fn expand_network_with_zero_seams(
    network: &crate::scene::Network,
    stroke: &crate::scene::Stroke,
    flat: f64,
    expansion: f64,
    dilation: f64,
) -> Result<Option<Vec<Contour>>, String> {
    use crate::{
        math::Transform,
        path::{Command, Path},
    };
    use std::collections::{HashMap, HashSet};
    if !has_zero_seam_edge(network) {
        return Ok(None);
    }
    let vertices: HashMap<&str, Point> = network
        .vertices
        .iter()
        .map(|v| (v.id.as_str(), v.point()))
        .collect();
    if vertices.len() != network.vertices.len() {
        return Err("Duplicate vector vertex".into());
    }
    let mut full_degree: HashMap<&str, usize> = HashMap::new();
    let mut incident: HashMap<&str, Vec<(usize, bool)>> = HashMap::new();
    let is_zero = |e: &crate::scene::Edge| {
        e.from != e.to
            && e.c1.is_none()
            && e.c2.is_none()
            && vertices
                .get(e.from.as_str())
                .zip(vertices.get(e.to.as_str()))
                .is_some_and(|(a, b)| *a == *b)
    };
    for (i, e) in network.edges.iter().enumerate() {
        if !vertices.contains_key(e.from.as_str()) || !vertices.contains_key(e.to.as_str()) {
            return Err("Missing vector vertex".into());
        }
        *full_degree.entry(e.from.as_str()).or_default() += 1;
        *full_degree.entry(e.to.as_str()).or_default() += 1;
        if !is_zero(e) {
            incident
                .entry(e.from.as_str())
                .or_default()
                .push((i, false));
            incident.entry(e.to.as_str()).or_default().push((i, true));
        }
    }
    let direction = |index: usize, reverse: bool| {
        let e = &network.edges[index];
        let (a, b, c) = if reverse {
            (vertices[e.to.as_str()], vertices[e.from.as_str()], e.c2)
        } else {
            (vertices[e.from.as_str()], vertices[e.to.as_str()], e.c1)
        };
        let tangent = c.filter(|p| (*p - a).length() > 1e-10).unwrap_or(b) - a;
        tangent.y.atan2(tangent.x)
    };
    for es in incident.values_mut() {
        es.sort_by(|a, b| direction(a.0, a.1).total_cmp(&direction(b.0, b.1)));
    }
    let mut starts = Vec::new();
    for (i, e) in network.edges.iter().enumerate() {
        if is_zero(e) {
            continue;
        }
        if incident.get(e.from.as_str()).map_or(0, Vec::len) != 2 {
            starts.push((e.from.as_str(), (i, false)));
        }
    }
    for (i, e) in network.edges.iter().enumerate() {
        if is_zero(e) {
            continue;
        }
        if incident.get(e.to.as_str()).map_or(0, Vec::len) != 2 {
            starts.push((e.to.as_str(), (i, true)));
        }
    }
    for (i, e) in network.edges.iter().enumerate() {
        if !is_zero(e) {
            starts.push((e.from.as_str(), (i, false)));
        }
    }
    let mut used = HashSet::new();
    let mut out = Vec::new();
    for (start, mut h) in starts {
        if used.contains(&h.0) {
            continue;
        }
        let mut walk = Vec::new();
        let mut closed = false;
        while used.insert(h.0) {
            walk.push(h);
            let e = &network.edges[h.0];
            let end = if h.1 { e.from.as_str() } else { e.to.as_str() };
            if end == start {
                closed = true;
                break;
            }
            let Some(es) = incident.get(end) else {
                break;
            };
            if es.len() != 2 {
                break;
            }
            if let Some(next) = es.iter().find(|cand| !used.contains(&cand.0)) {
                h = *next;
            } else {
                break;
            }
        }
        let half_width = stroke.width
            * if stroke.align == "center" || !closed {
                0.5
            } else {
                1.
            }
            + dilation;
        if walk
            .iter()
            .min_by_key(|cand| cand.0)
            .is_some_and(|cand| cand.1)
        {
            walk.reverse();
            for cand in &mut walk {
                cand.1 = !cand.1;
            }
        }
        let first_e = &network.edges[walk[0].0];
        let walk_start = if walk[0].1 {
            first_e.to.as_str()
        } else {
            first_e.from.as_str()
        };
        let last_h = *walk.last().expect("nonempty walk");
        let last_e = &network.edges[last_h.0];
        let walk_end = if last_h.1 {
            last_e.from.as_str()
        } else {
            last_e.to.as_str()
        };
        let mut path = Path::default();
        for (idx, &(edge_idx, rev)) in walk.iter().enumerate() {
            let e = &network.edges[edge_idx];
            let (a, b, c1, c2) = if rev {
                (
                    vertices[e.to.as_str()],
                    vertices[e.from.as_str()],
                    e.c2,
                    e.c1,
                )
            } else {
                (
                    vertices[e.from.as_str()],
                    vertices[e.to.as_str()],
                    e.c1,
                    e.c2,
                )
            };
            if idx == 0 {
                path.commands.push(Command::Move(a));
            }
            path.commands.push(
                if let Some((k1, k2)) = crate::vector_geometry::edge_cubic_controls(a, b, c1, c2) {
                    Command::Cubic(k1, k2, b)
                } else {
                    Command::Line(b)
                },
            );
        }
        if closed {
            path.commands.push(Command::Close);
            let local = path.flatten(Transform::default(), flat)?;
            out.extend(expand(&local, stroke, expansion, dilation)?);
            continue;
        }
        let start_open = full_degree.get(walk_start).copied().unwrap_or(0) <= 1;
        let end_open = full_degree.get(walk_end).copied().unwrap_or(0) <= 1;
        let local = path.flatten(Transform::default(), flat)?;
        if start_open && end_open {
            out.extend(expand(&local, stroke, expansion, dilation)?);
            continue;
        }
        let mut butt_stroke = stroke.clone();
        butt_stroke.cap = "butt".into();
        out.extend(expand(&local, &butt_stroke, expansion, dilation)?);
        if stroke.dash.is_empty() && stroke.width_profile.is_empty() && half_width > 0. {
            if let Some(contour) = local.first()
                && contour.points.len() >= 2
            {
                let pts = &contour.points;
                if start_open {
                    emit_single_open_cap(
                        pts[0],
                        pts[0] - pts[1],
                        half_width,
                        resolved_start_cap(stroke),
                        expansion,
                        &mut out,
                    )?;
                }
                if end_open {
                    let n = pts.len();
                    emit_single_open_cap(
                        pts[n - 1],
                        pts[n - 1] - pts[n - 2],
                        half_width,
                        resolved_end_cap(stroke),
                        expansion,
                        &mut out,
                    )?;
                }
            }
        }
    }
    Ok(Some(out))
}

fn emit_single_open_cap(
    endpoint: Point,
    outward_dir: Point,
    r: f64,
    cap: &str,
    tolerance: f64,
    out: &mut Vec<Contour>,
) -> Result<(), String> {
    match cap {
        "round" => out.push(disk(endpoint, r, tolerance)?),
        "square" if outward_dir.length() > 1e-10 => {
            let t = outward_dir * (1. / outward_dir.length());
            let n = t.normal() * r;
            let tip = endpoint + t * r;
            out.push(polygon(vec![endpoint + n, tip + n, tip - n, endpoint - n]));
        }
        _ => {}
    }
    Ok(())
}
