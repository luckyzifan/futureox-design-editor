//! Exact-tangent stroke expansion for curved vector paths.
//!
//! Flattening a curved path into a polyline discards the analytic tangents at
//! open endpoints and smooth curve junctions. Flat butt caps then tilt along
//! the final discretization chord and smooth cubic junctions sprout spurious
//! miter spikes (issue #6736). Expanding uniform solid strokes directly from the
//! curved commands keeps exact endpoint normals and C1-smooth curve junctions
//! while falling back cleanly to polyline expansion for polylines, dashes,
//! variable-width profiles, markers, and extreme normalized tolerances.

use crate::{
    math::{Point, Transform},
    path::{Command, Contour, Path},
    scene::Stroke,
};

#[derive(Clone, Copy)]
struct CurveVertex {
    p: Point,
    in_tan: Option<Point>,
    out_tan: Option<Point>,
}

struct TangentContour {
    vertices: Vec<CurveVertex>,
    closed: bool,
}

fn can_use_curve_tangents(path: &Path, s: &Stroke, expansion: f64, dilation: f64) -> bool {
    if expansion < 1e-6 || (s.width == 0. && dilation == 0.) || s.width * 2. + dilation * 2. > 20000.
    {
        return false;
    }
    if !s.dash.is_empty()
        || !s.width_profile.is_empty()
        || !s.start_marker.is_none()
        || !s.end_marker.is_none()
    {
        return false;
    }
    let mut has_curve = false;
    for command in &path.commands {
        match command {
            Command::Cubic(..) | Command::Quad(..) | Command::Arc { .. } => has_curve = true,
            Command::SmoothCorner(_) => return false,
            Command::Move(_) | Command::Line(_) | Command::Close => {}
        }
    }
    has_curve
}

fn unit_vector(v: Point) -> Option<Point> {
    let len = v.length();
    if len.is_finite() && len > 1e-10 {
        Some(v * (1. / len))
    } else {
        None
    }
}

fn cubic_start_tangent(a: Point, b: Point, c: Point, d: Point) -> Option<Point> {
    // B'(t) = 3(b-a) + 6t(c-2b+a) + ... as t -> 0+
    unit_vector((b - a) * 3.)
        .or_else(|| unit_vector((c - b * 2. + a) * 6.))
        .or_else(|| unit_vector(d - a))
}

fn cubic_end_tangent(a: Point, b: Point, c: Point, d: Point) -> Option<Point> {
    // B'(1-u) = 3(d-c) + 6u(2c-d-b) + ... as u -> 0+
    unit_vector((d - c) * 3.)
        .or_else(|| unit_vector((c * 2. - d - b) * 6.))
        .or_else(|| unit_vector(d - a))
}

fn distance_to_segment(p: Point, a: Point, b: Point) -> f64 {
    let d = b - a;
    let t = ((p - a).dot(d) / d.dot(d).max(1e-30)).clamp(0., 1.);
    (p - a.lerp(b, t)).length()
}

fn cubic_flat_for_stroke(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
    flat_tol: f64,
    cos_max_turn: Option<f64>,
    depth: u8,
) -> bool {
    let dist_b = distance_to_segment(b, a, d);
    let dist_c = distance_to_segment(c, a, d);
    if !(dist_b <= flat_tol && dist_c <= flat_tol) {
        return false;
    }
    let Some(cos_limit) = cos_max_turn else {
        return true;
    };
    if depth >= 16 || (d - a).length() <= 1e-10 {
        return true;
    }
    let Some(chord) = unit_vector(d - a) else {
        return true;
    };
    let (Some(t0), Some(t1)) = (cubic_start_tangent(a, b, c, d), cubic_end_tangent(a, b, c, d))
    else {
        return true;
    };
    t0.dot(chord) > 0.5 && t1.dot(chord) > 0.5 && t0.dot(t1) >= cos_limit
}

fn flatten_cubic_with_tangents(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
    flat_tol: f64,
    cos_max_turn: Option<f64>,
    vertices: &mut Vec<CurveVertex>,
    total_points: &mut usize,
) -> Result<(), String> {
    #[derive(Clone, Copy)]
    struct Frame {
        a: Point,
        b: Point,
        c: Point,
        d: Point,
        depth: u8,
    }
    let mut stack = [Frame {
        a,
        b,
        c,
        d,
        depth: 0,
    }; 32];
    let mut len = 1usize;
    while len > 0 {
        len -= 1;
        let Frame { a, b, c, d, depth } = stack[len];
        if *total_points > 131_072 {
            return Err("Curve subdivision budget exceeded".into());
        }
        if cubic_flat_for_stroke(a, b, c, d, flat_tol, cos_max_turn, depth) {
            if (d - a).length() > 1e-10 {
                let t0 = cubic_start_tangent(a, b, c, d);
                let t1 = cubic_end_tangent(a, b, c, d);
                if let Some(prev) = vertices.last_mut() {
                    prev.out_tan = t0;
                }
                vertices.push(CurveVertex {
                    p: d,
                    in_tan: t1,
                    out_tan: None,
                });
                *total_points += 1;
            }
            continue;
        }
        if depth == 24 || len + 2 > stack.len() {
            return Err("Curve cannot satisfy error tolerance".into());
        }
        let ab = a.lerp(b, 0.5);
        let bc = b.lerp(c, 0.5);
        let cd = c.lerp(d, 0.5);
        let abc = ab.lerp(bc, 0.5);
        let bcd = bc.lerp(cd, 0.5);
        let mid = abc.lerp(bcd, 0.5);
        stack[len] = Frame {
            a: mid,
            b: bcd,
            c: cd,
            d,
            depth: depth + 1,
        };
        stack[len + 1] = Frame {
            a,
            b: ab,
            c: abc,
            d: mid,
            depth: depth + 1,
        };
        len += 2;
    }
    Ok(())
}

fn flatten_path_with_tangents(
    path: &Path,
    flat: f64,
    expansion: f64,
    max_radius: f64,
) -> Result<Vec<TangentContour>, String> {
    if !flat.is_finite() || flat <= 0. || flat > 10. {
        return Err("Invalid flattening tolerance".into());
    }
    let flat_tol = if path
        .commands
        .iter()
        .any(|c| matches!(c, Command::Cubic(..) | Command::Quad(..)))
    {
        let mut extent = 0_f64;
        for command in &path.commands {
            let points = match *command {
                Command::Move(p) | Command::Line(p) => [Some(p), None, None],
                Command::Quad(a, b) => [Some(a), Some(b), None],
                Command::Cubic(a, b, c) => [Some(a), Some(b), Some(c)],
                _ => [None, None, None],
            };
            for p in points.into_iter().flatten() {
                extent = extent.max(p.x.abs()).max(p.y.abs());
            }
        }
        let roundoff = 64. * f64::EPSILON * extent;
        if !extent.is_finite() || roundoff >= flat {
            return Err("Curve cannot satisfy error tolerance at this coordinate precision".into());
        }
        flat - roundoff
    } else {
        flat
    };
    let cos_max_turn = if max_radius > 0. && expansion > 0. {
        Some((1. - 2. * (expansion / max_radius).min(1.)).max(0.5))
    } else {
        None
    };

    let mut contours = Vec::new();
    let mut current = TangentContour {
        vertices: Vec::new(),
        closed: false,
    };
    let mut pen = Point::default();
    let mut first = Point::default();
    let mut total_points = 0usize;

    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                if !current.vertices.is_empty() {
                    contours.push(current);
                    current = TangentContour {
                        vertices: Vec::new(),
                        closed: false,
                    };
                }
                pen = p;
                first = p;
                current.vertices.push(CurveVertex {
                    p,
                    in_tan: None,
                    out_tan: None,
                });
                total_points += 1;
            }
            Command::Line(p) => {
                if let Some(t) = unit_vector(p - pen) {
                    if let Some(prev) = current.vertices.last_mut() {
                        prev.out_tan = Some(t);
                    }
                    current.vertices.push(CurveVertex {
                        p,
                        in_tan: Some(t),
                        out_tan: None,
                    });
                    total_points += 1;
                }
                pen = p;
            }
            Command::Quad(c, d) => {
                let b1 = pen.lerp(c, 2. / 3.);
                let c1 = d.lerp(c, 2. / 3.);
                flatten_cubic_with_tangents(
                    pen,
                    b1,
                    c1,
                    d,
                    flat_tol,
                    cos_max_turn,
                    &mut current.vertices,
                    &mut total_points,
                )?;
                pen = d;
            }
            Command::Cubic(b, c, d) => {
                flatten_cubic_with_tangents(
                    pen,
                    b,
                    c,
                    d,
                    flat_tol,
                    cos_max_turn,
                    &mut current.vertices,
                    &mut total_points,
                )?;
                pen = d;
            }
            Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => {
                let arc_radius = radius.x.abs().max(radius.y.abs());
                let effective_radius = arc_radius.max(max_radius);
                let tol = flat.min(expansion);
                let step = if effective_radius <= tol {
                    std::f64::consts::FRAC_PI_2
                } else {
                    2. * (1. - tol / effective_radius).clamp(-1., 1.).acos()
                };
                let segments = (sweep.abs() / step.max(1e-9)).ceil().max(1.) as usize;
                if segments > 131_072 {
                    return Err("Arc subdivision budget exceeded".into());
                }
                let sign = if sweep >= 0. { 1. } else { -1. };
                let arc_point = |angle: f64| {
                    let (s, c) = angle.sin_cos();
                    center + Point::new(radius.x * c, radius.y * s)
                };
                let arc_tan = |angle: f64| {
                    let (s, c) = angle.sin_cos();
                    unit_vector(Point::new(-radius.x * s, radius.y * c) * sign)
                };
                let p0 = arc_point(start);
                if (p0 - pen).length() <= 1e-6
                    && let Some(prev) = current.vertices.last_mut()
                {
                    prev.out_tan = arc_tan(start);
                }
                for i in 1..=segments {
                    let angle = start + sweep * i as f64 / segments as f64;
                    let p = arc_point(angle);
                    let tan = arc_tan(angle);
                    if i > 1
                        && let Some(prev) = current.vertices.last_mut()
                        && prev.out_tan.is_none()
                    {
                        prev.out_tan = prev.in_tan;
                    }
                    if (p - pen).length() > 1e-10 {
                        current.vertices.push(CurveVertex {
                            p,
                            in_tan: tan,
                            out_tan: (i < segments).then_some(tan).flatten(),
                        });
                        total_points += 1;
                    }
                    pen = p;
                }
            }
            Command::Close => {
                current.closed = true;
                if current.vertices.len() > 1
                    && (current.vertices[current.vertices.len() - 1].p - first).length() < 1e-10
                {
                    let closed_end = current.vertices.pop().expect("closed vertex");
                    current.vertices[0].in_tan = closed_end.in_tan;
                } else if current.vertices.len() > 1
                    && let Some(t) = unit_vector(first - pen)
                {
                    let last = current.vertices.len() - 1;
                    current.vertices[last].out_tan = Some(t);
                    current.vertices[0].in_tan = Some(t);
                }
                pen = first;
            }
            Command::SmoothCorner(_) => {
                return Err("SmoothCorner unsupported in curve_tangents".into());
            }
        }
    }
    if !current.vertices.is_empty() {
        contours.push(current);
    }
    Ok(contours)
}

fn tangent_contour_has_area(contour: &TangentContour) -> bool {
    if !contour.closed || contour.vertices.len() < 3 {
        return false;
    }
    let n = contour.vertices.len();
    let mut area2 = 0.0_f64;
    for i in 0..n {
        let a = contour.vertices[i].p;
        let b = contour.vertices[(i + 1) % n].p;
        area2 += a.x * b.y - b.x * a.y;
    }
    area2.abs() > 1e-6
}

fn outline_tangent_contour(
    contour: &TangentContour,
    width: f64,
    start_cap: &str,
    end_cap: &str,
    join: &str,
    miter_limit: f64,
    tolerance: f64,
    out: &mut Vec<Contour>,
    output_points: &mut usize,
) -> Result<(), String> {
    if width == 0. {
        return Ok(());
    }
    let r = width / 2.;
    let mut push = |c: Contour| -> Result<(), String> {
        *output_points += c.points.len();
        if *output_points > 2_000_000 {
            return Err("Stroke output budget exceeded".to_string());
        }
        out.push(c);
        Ok(())
    };

    let vs = &contour.vertices;
    if vs.len() < 2 {
        if (start_cap == "round" || end_cap == "round") && !vs.is_empty() {
            push(super::disk(vs[0].p, r, tolerance)?)?;
        }
        return Ok(());
    }

    let edges = if contour.closed {
        vs.len()
    } else {
        vs.len() - 1
    };
    for i in 0..edges {
        let a = vs[i];
        let b = vs[(i + 1) % vs.len()];
        let Some(chord_tan) = unit_vector(b.p - a.p) else {
            continue;
        };
        let ta = a
            .out_tan
            .filter(|t| t.dot(chord_tan) > 0.)
            .unwrap_or(chord_tan);
        let tb = b
            .in_tan
            .filter(|t| t.dot(chord_tan) > 0.)
            .unwrap_or(chord_tan);
        let na = ta.normal() * r;
        let nb = tb.normal() * r;
        let pa = if !contour.closed && i == 0 && start_cap == "square" {
            a.p - ta * r
        } else {
            a.p
        };
        let pb = if !contour.closed && i == edges - 1 && end_cap == "square" {
            b.p + tb * r
        } else {
            b.p
        };
        let a_pos = pa + na;
        let b_pos = pb + nb;
        let b_neg = pb - nb;
        let a_neg = pa - na;
        let pos_forward = (b_pos - a_pos).dot(chord_tan) > 0.;
        let neg_forward = (b_neg - a_neg).dot(chord_tan) > 0.;
        if pos_forward && neg_forward {
            push(super::polygon(vec![a_pos, b_pos, b_neg, a_neg]))?;
        } else if !pos_forward {
            // Concave positive side (curvature radius < r): emit convex outer
            // half-quad plus two positive inner triangles without self-crossing.
            push(super::polygon(vec![pa, pb, b_neg, a_neg]))?;
            push(super::polygon(vec![pa, pb, a_pos]))?;
            push(super::polygon(vec![pa, pb, b_pos]))?;
        } else {
            push(super::polygon(vec![pa, a_pos, b_pos, pb]))?;
            push(super::polygon(vec![pa, a_neg, pb]))?;
            push(super::polygon(vec![pa, b_neg, pb]))?;
        }
    }

    for i in 0..vs.len() {
        let v = vs[i];
        if !contour.closed && (i == 0 || i == vs.len() - 1) {
            let cap = if i == 0 { start_cap } else { end_cap };
            if cap == "round" {
                push(super::disk(v.p, r, tolerance)?)?;
            }
            continue;
        }
        let prev = vs[(i + vs.len() - 1) % vs.len()];
        let next = vs[(i + 1) % vs.len()];
        let Some(a) = v.in_tan.or_else(|| unit_vector(v.p - prev.p)) else {
            continue;
        };
        let Some(b) = v.out_tan.or_else(|| unit_vector(next.p - v.p)) else {
            continue;
        };
        let turn = a.cross(b);
        if turn.abs() < 1e-9 {
            if a.dot(b) < 0. && join == "round" {
                push(super::disk(v.p, r, tolerance)?)?;
            }
            continue;
        }
        let sign = -turn.signum();
        let left = v.p + a.normal() * (r * sign);
        let right = v.p + b.normal() * (r * sign);
        if join == "round" {
            push(super::profile::arc(
                v.p,
                left,
                turn.atan2(a.dot(b)),
                tolerance,
            )?)?;
            continue;
        }
        let mut poly = vec![v.p, left];
        if join == "miter" {
            let t = (right - left).cross(b) / turn;
            let m = left + a * t;
            if m.finite() && (m - v.p).length() <= r * miter_limit {
                poly.push(m);
            }
        }
        poly.push(right);
        push(super::polygon(poly))?;
    }
    Ok(())
}

fn expand_path_impl(
    path: &Path,
    s: &Stroke,
    flat: f64,
    expansion: f64,
    dilation: f64,
    double_open: bool,
) -> Result<Vec<Contour>, String> {
    if !can_use_curve_tangents(path, s, expansion, dilation) {
        let local = path.flatten(Transform::default(), flat)?;
        return if double_open {
            super::expand_clipped_to_fill(&local, s, expansion, dilation)
        } else {
            super::expand(&local, s, expansion, dilation)
        };
    }
    super::validate(s)?;
    if !expansion.is_finite()
        || expansion <= 0.
        || !dilation.is_finite()
        || !(0. ..=1000.).contains(&dilation)
    {
        return Err("Invalid stroke expansion tolerance".into());
    }
    let max_r = s.width * if s.align == "center" { 0.5 } else { 1. } + dilation;
    let contours = flatten_path_with_tangents(path, flat, expansion, max_r)?;
    let start_cap = super::resolved_start_cap(s);
    let end_cap = super::resolved_end_cap(s);
    let mut out = Vec::new();
    let mut output_points = 0usize;
    for contour in &contours {
        let double = s.align != "center" && (double_open || tangent_contour_has_area(contour));
        let width = s.width * if double { 2. } else { 1. } + dilation * 2.;
        outline_tangent_contour(
            contour,
            width,
            start_cap,
            end_cap,
            &s.join,
            s.miter_limit,
            expansion,
            &mut out,
            &mut output_points,
        )?;
    }
    Ok(out)
}

pub(crate) fn expand_path(
    path: &Path,
    s: &Stroke,
    flat: f64,
    expansion: f64,
    dilation: f64,
) -> Result<Vec<Contour>, String> {
    expand_path_impl(path, s, flat, expansion, dilation, false)
}

pub(crate) fn expand_path_clipped_to_fill(
    path: &Path,
    s: &Stroke,
    flat: f64,
    expansion: f64,
    dilation: f64,
) -> Result<Vec<Contour>, String> {
    expand_path_impl(path, s, flat, expansion, dilation, true)
}

pub(crate) fn expand_path_split_open(
    path: &Path,
    s: &Stroke,
    flat: f64,
    expansion: f64,
    dilation: f64,
) -> Result<(Vec<Contour>, Vec<Contour>), String> {
    if !can_use_curve_tangents(path, s, expansion, dilation) {
        let local = path.flatten(Transform::default(), flat)?;
        let (closed_lines, open_lines): (Vec<_>, Vec<_>) =
            local.into_iter().partition(|c| c.closed);
        let closed_out = if closed_lines.is_empty() {
            Vec::new()
        } else {
            super::expand(&closed_lines, s, expansion, dilation)?
        };
        let open_out = if open_lines.is_empty() {
            Vec::new()
        } else {
            super::expand(&open_lines, s, expansion, dilation)?
        };
        return Ok((closed_out, open_out));
    }
    super::validate(s)?;
    if !expansion.is_finite()
        || expansion <= 0.
        || !dilation.is_finite()
        || !(0. ..=1000.).contains(&dilation)
    {
        return Err("Invalid stroke expansion tolerance".into());
    }
    let max_r = s.width * if s.align == "center" { 0.5 } else { 1. } + dilation;
    let contours = flatten_path_with_tangents(path, flat, expansion, max_r)?;
    let start_cap = super::resolved_start_cap(s);
    let end_cap = super::resolved_end_cap(s);
    let mut closed_out = Vec::new();
    let mut open_out = Vec::new();
    let mut output_points = 0usize;
    for contour in &contours {
        let double = s.align != "center" && tangent_contour_has_area(contour);
        let width = s.width * if double { 2. } else { 1. } + dilation * 2.;
        let target = if contour.closed {
            &mut closed_out
        } else {
            &mut open_out
        };
        outline_tangent_contour(
            contour,
            width,
            start_cap,
            end_cap,
            &s.join,
            s.miter_limit,
            expansion,
            target,
            &mut output_points,
        )?;
    }
    Ok((closed_out, open_out))
}

#[cfg(test)]
mod tests {
    use super::expand_path;
    use crate::{
        math::Point,
        path::{Command, Path},
        scene::Stroke,
    };

    #[test]
    fn open_cubic_arc_butt_cap_uses_exact_analytic_tangent_6736() {
        // Exact local cubic arc from 117.sketch Ellipse 39 (529867C8-3A79-4962-A0E0-232869FB114D).
        let path = Path {
            commands: vec![
                Command::Move(Point::new(0.36390599999999995, 21.61883926391602)),
                Command::Cubic(
                    Point::new(0.125298, 20.44980053071976),
                    Point::new(0., 19.239534671047213),
                    Point::new(0., 17.999996903011326),
                ),
                Command::Cubic(
                    Point::new(0., 8.05887633124924),
                    Point::new(8.058869999999999, 0.),
                    Point::new(18., 0.),
                ),
            ],
            ..Path::default()
        };
        let stroke: Stroke = serde_json::from_value(serde_json::json!({
            "visible": true,
            "width": 4.0,
            "align": "center",
            "cap": "butt",
            "join": "miter",
            "miterLimit": 10.0,
            "paint": { "kind": "solid", "color": "#000000" }
        }))
        .expect("stroke");

        for tol in [0.125, 0.0625, 0.01] {
            let expanded = expand_path(&path, &stroke, tol, tol, 0.).expect("expand");
            let mut min_x = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for c in &expanded {
                for p in &c.points {
                    min_x = min_x.min(p.x);
                    max_x = max_x.max(p.x);
                    min_y = min_y.min(p.y);
                    max_y = max_y.max(p.y);
                }
            }
            assert!(
                (min_x - (-2.0)).abs() < 1e-9,
                "tol={tol} min_x={min_x} must not sprout C1 miter spike"
            );
            assert!(
                (max_x - 18.0).abs() < 1e-9,
                "tol={tol} max_x={max_x} must not overshoot x=18 butt cap"
            );
            assert!(
                (min_y - (-2.0)).abs() < 1e-9,
                "tol={tol} min_y={min_y}"
            );
            assert!(
                (max_y - 22.018805419).abs() < 1e-5,
                "tol={tol} max_y={max_y}"
            );
        }
    }
}
