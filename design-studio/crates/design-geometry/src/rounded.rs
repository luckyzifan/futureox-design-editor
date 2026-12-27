//! Parameterized cubic corner construction, validated against real Figma
//! flattened paths. The authored rectangle uses this path for rendering,
//! picking, stroke expansion and export. No raster correction/model inference.
use crate::{
    math::Point,
    path::{Command, Path},
};

fn sanitize_radii(radii: [f64; 4]) -> [f64; 4] {
    radii.map(|r| if r.is_finite() && r > 0. { r } else { 0. })
}

fn edge_limit(extent: f64, r: f64, adj: f64) -> f64 {
    if !extent.is_finite() || extent <= 0. || r <= 0. {
        return 0.;
    }
    let sum = r + adj;
    let num = extent * r;
    let ratio = if num.is_finite() && sum.is_finite() && sum > 0. {
        num / sum
    } else {
        // Avoid `inf / inf = NaN` when `r` or `extent * r` overflows f64.
        extent / (1. + adj / r)
    };
    if ratio.is_finite() {
        ratio.clamp(0., extent)
    } else {
        0.
    }
}

fn corner_limit(width: f64, height: f64, radii: [f64; 4], i: usize) -> f64 {
    if !width.is_finite() || !height.is_finite() || width <= 0. || height <= 0. {
        return 0.;
    }
    let r = radii[i];
    if r <= 0. {
        return 0.;
    }
    let horizontal = match i {
        0 => 1,
        1 => 0,
        2 => 3,
        _ => 2,
    };
    let vertical = 3 - i;
    edge_limit(width, r, radii[horizontal]).min(edge_limit(height, r, radii[vertical]))
}

/// Radius actually consumed by each corner, in TL, TR, BR, BL order.
/// Matches the limit inside [`rectangle`] before smoothing expands the handle.
pub fn fitted_radii(width: f64, height: f64, radii: [f64; 4]) -> [f64; 4] {
    let radii = sanitize_radii(radii);
    let mut fitted = [0.; 4];
    for i in 0..4 {
        let r = radii[i];
        let limit = corner_limit(width, height, radii, i);
        fitted[i] = r.clamp(0., limit.max(0.));
    }
    fitted
}

pub fn rectangle(width: f64, height: f64, radii: [f64; 4], smoothing: f64) -> Path {
    if !width.is_finite() || !height.is_finite() {
        return Path::default();
    }
    let radii = sanitize_radii(radii);
    let smoothing = if smoothing.is_finite() {
        smoothing.clamp(0., 1.)
    } else {
        0.
    };
    let mut path = Path::default();
    path.commands.reserve(17);
    let mut bias = Vec::with_capacity(if smoothing != 0. { 17 } else { 0 });
    let push = |path: &mut Path,
                bias: &mut Vec<Option<crate::path::SmoothCoverageBias>>,
                command,
                coverage| {
        path.commands.push(command);
        if smoothing != 0. {
            bias.push(coverage);
        }
    };
    for i in 0..4 {
        let r = radii[i];
        let orient = |p: Point| match i {
            0 => p,
            1 => Point::new(width - p.y, p.x),
            2 => Point::new(width - p.x, height - p.y),
            _ => Point::new(p.y, height - p.x),
        };
        if r == 0. {
            let p = orient(Point::new(0., 0.));
            push(
                &mut path,
                &mut bias,
                if i == 0 {
                    Command::Move(p)
                } else {
                    Command::Line(p)
                },
                None,
            );
            continue;
        }
        let limit = corner_limit(width, height, radii, i);
        let r = r.clamp(0., limit.max(0.));
        if r == 0. {
            let p = orient(Point::new(0., 0.));
            push(
                &mut path,
                &mut bias,
                if i == 0 {
                    Command::Move(p)
                } else {
                    Command::Line(p)
                },
                None,
            );
            continue;
        }
        if smoothing == 0. {
            let p = orient(Point::new(0., r));
            push(
                &mut path,
                &mut bias,
                if i == 0 {
                    Command::Move(p)
                } else {
                    Command::Line(p)
                },
                None,
            );
            let center = match i {
                0 => Point::new(r, r),
                1 => Point::new(width - r, r),
                2 => Point::new(width - r, height - r),
                _ => Point::new(r, height - r),
            };
            push(
                &mut path,
                &mut bias,
                Command::Arc {
                    center,
                    radius: Point::new(r, r),
                    start: std::f64::consts::PI + i as f64 * std::f64::consts::FRAC_PI_2,
                    sweep: std::f64::consts::FRAC_PI_2,
                },
                None,
            );
            continue;
        }
        let s = if r > 0. {
            let extra = (limit / r - 1.).max(0.);
            if extra.is_finite() {
                smoothing.min(extra)
            } else {
                smoothing
            }
        } else {
            0.
        };
        let consumed = (1. + s) * r;
        let theta = s * std::f64::consts::FRAC_PI_4;
        let (sin, cos) = theta.sin_cos();
        // Stable forms of r*(1-cos(theta)) and d/tan(theta).
        let d = r * sin * sin / (1. + cos);
        let c = r * sin * cos / (1. + cos);
        let end = r * (1. - sin);
        let b = (consumed - end - c) / 3.;
        let a = 2. * b;
        let k = 4. / 3. * ((std::f64::consts::FRAC_PI_2 - 2. * theta) / 4.).tan() * r;
        let points = [
            Point::new(0., consumed),
            Point::new(0., consumed - a),
            Point::new(0., end + c),
            Point::new(d, end),
            Point::new(d + k * sin, end - k * cos),
            Point::new(end - k * cos, d + k * sin),
            Point::new(end, d),
            Point::new(end + c, 0.),
            Point::new(consumed - a, 0.),
            Point::new(consumed, 0.),
        ];
        let p = points.map(orient);
        push(
            &mut path,
            &mut bias,
            if i == 0 {
                Command::Move(p[0])
            } else {
                Command::Line(p[0])
            },
            None,
        );
        if s > 0. {
            push(
                &mut path,
                &mut bias,
                Command::Cubic(p[1], p[2], p[3]),
                Some(crate::path::SmoothCoverageBias::Shoulder(s)),
            );
        }
        if s < 1. {
            push(
                &mut path,
                &mut bias,
                Command::Cubic(p[4], p[5], p[6]),
                Some(crate::path::SmoothCoverageBias::Arc(s)),
            );
        }
        if s > 0. {
            push(
                &mut path,
                &mut bias,
                Command::Cubic(p[7], p[8], p[9]),
                Some(crate::path::SmoothCoverageBias::Shoulder(s)),
            );
        }
    }
    push(&mut path, &mut bias, Command::Close, None);
    if bias.iter().any(Option::is_some) {
        path.coverage_bias = bias;
        path.coverage_center = Some(Point::new(width * 0.5, height * 0.5));
    }
    path
}

/// Recover the fill-only coverage residual for a cubic that is a smooth-corner
/// shoulder or circular section. Vector networks and Boolean results store the
/// same controls as [`rectangle`] but not the residual itself. A pure circular
/// corner (`smoothing == 0`) stays unmatched: its frozen flatten is a different
/// cubic and already matches without this residual.
pub fn infer_smooth_coverage_bias(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
) -> Option<crate::path::SmoothCoverageBias> {
    if controls_follow_chord(a, b, c, d) {
        return None;
    }
    if let Some((smoothing, _)) = shoulder_fit(a, b, c, d).or_else(|| shoulder_fit(d, c, b, a)) {
        return Some(crate::path::SmoothCoverageBias::Shoulder(smoothing));
    }
    if let Some((smoothing, _)) = arc_fit(a, b, c, d).or_else(|| arc_fit(d, c, b, a)) {
        return Some(crate::path::SmoothCoverageBias::Arc(smoothing));
    }
    None
}

/// A float32 Figma flatten of a smooth rectangle is the same corner construction
/// with coordinates rounded to a few ulps. Rebuilding that rectangle in f64 puts
/// the fill on the contour the live rounded rectangle already matches. Anything
/// that is not that construction, including a pure circular flatten, stays put.
pub fn dequantized_smooth_rectangle(path: &Path) -> Option<Path> {
    if !path.coverage_bias.is_empty() || path.commands.len() > 48 {
        return None;
    }
    // Allocation-free reject for paths that cannot decode to at most eight
    // smooth corners (each corner is 1..=3 cubics; max 24 cubics). Ordinary
    // polygons/arc/quad paths and dense cubic paths return None before
    // contour_segments allocates its segment/run/corner vectors.
    let mut cubic_count = 0usize;
    for command in &path.commands {
        match command {
            Command::Move(_) | Command::Line(_) | Command::Close => {}
            Command::Cubic(..) => {
                cubic_count += 1;
                if cubic_count > 24 {
                    return None;
                }
            }
            _ => return None,
        }
    }
    if cubic_count == 0 {
        return None;
    }
    let cubics = smooth_rectangle_cubics(path)?;
    if cubics.is_empty() || cubics.len() > 8 {
        return None;
    }
    let (width, height) = rectangle_extent(path)?;
    let slots = [
        Point::new(0., 0.),
        Point::new(width, 0.),
        Point::new(width, height),
        Point::new(0., height),
    ];
    let mut radii = [0.; 4];
    let mut positive_smoothing = Vec::new();
    let mut saw_quarter = false;
    for corner in &cubics {
        let (sharp, radius, smoothing) = corner_parameters(corner)?;
        let (slot, distance) = slots
            .iter()
            .enumerate()
            .map(|(index, corner)| (index, (*corner - sharp).length()))
            .min_by(|(_, left), (_, right)| left.total_cmp(right))?;
        if distance > 1e-3 || radii[slot] != 0. {
            return None;
        }
        radii[slot] = radius;
        if smoothing > 0. {
            positive_smoothing.push(smoothing);
        } else {
            saw_quarter = true;
        }
    }
    let mut candidates = positive_smoothing;
    if candidates.is_empty() && saw_quarter {
        // Fitted smoothing collapsed to a quarter circle. Any positive authored
        // value produces that same cubic; zero would switch it to an arc command.
        candidates.push(1.);
    }
    candidates.sort_by(|a, b| a.total_cmp(b));
    candidates.dedup();
    let source = cubic_controls(path)?;
    let mut best: Option<(f64, Path)> = None;
    for smoothing in candidates {
        let built = rectangle(width, height, radii, smoothing);
        let Some(controls) = cubic_controls(&built) else {
            continue;
        };
        let Some(drift) = cubic_drift(&source, &controls) else {
            continue;
        };
        if drift <= 5e-5 && best.as_ref().is_none_or(|(previous, _)| drift < *previous) {
            best = Some((drift, built));
        }
    }
    let (_, built) = best?;
    (!built.coverage_bias.is_empty()).then_some(built)
}

fn quantize_f32(value: f64) -> f64 {
    value as f32 as f64
}

enum Seg {
    Line,
    Cubic {
        a: Point,
        b: Point,
        c: Point,
        d: Point,
    },
}

fn contour_segments(path: &Path) -> Option<Vec<Seg>> {
    let mut pen = Point::default();
    let mut start = pen;
    let mut segs = Vec::new();
    let mut closed = false;
    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                if !segs.is_empty() || closed {
                    return None;
                }
                pen = p;
                start = p;
            }
            Command::Line(p) => {
                if (p - pen).length() > 1e-8 {
                    segs.push(Seg::Line);
                }
                pen = p;
            }
            Command::Cubic(b, c, d) => {
                segs.push(Seg::Cubic { a: pen, b, c, d });
                pen = d;
            }
            Command::Close => {
                if (pen - start).length() > 1e-8 {
                    segs.push(Seg::Line);
                }
                closed = true;
            }
            _ => return None,
        }
    }
    closed.then_some(segs)
}

type Cubic = (Point, Point, Point, Point);

fn smooth_rectangle_cubics(path: &Path) -> Option<Vec<Vec<Cubic>>> {
    let segs = contour_segments(path)?;
    let mut run = Vec::new();
    let mut runs = Vec::new();
    for seg in segs {
        match seg {
            Seg::Cubic { a, b, c, d } => run.push((a, b, c, d)),
            Seg::Line => {
                if !run.is_empty() {
                    runs.push(std::mem::take(&mut run));
                }
            }
        }
    }
    if !run.is_empty() {
        runs.push(run);
    }
    let mut corners = Vec::new();
    for run in runs {
        let mut index = 0;
        while index < run.len() {
            let mut taken = None;
            for len in 1..=3.min(run.len() - index) {
                if corner_axes(&run[index..index + len]).is_some() {
                    taken = Some(len);
                    break;
                }
            }
            let len = taken?;
            corners.push(run[index..index + len].to_vec());
            index += len;
        }
    }
    (!corners.is_empty()).then_some(corners)
}

/// `true` is horizontal. A corner leaves one rectangle edge and arrives on the other.
fn tangent_axis(delta: Point) -> Option<bool> {
    let len = delta.length();
    if len < 1e-6 {
        return None;
    }
    let horizontal = delta.x.abs() / len;
    if horizontal > 0.999 {
        Some(true)
    } else if delta.y.abs() / len > 0.999 {
        Some(false)
    } else {
        None
    }
}

fn corner_axes(corner: &[Cubic]) -> Option<(bool, bool)> {
    let (a, b, _, _) = *corner.first()?;
    let (_, _, c, d) = *corner.last()?;
    let start = tangent_axis(b - a)?;
    let end = tangent_axis(d - c)?;
    (start != end).then_some((start, end))
}

fn fit_cubic(a: Point, b: Point, c: Point, d: Point) -> Option<(f64, f64)> {
    if controls_follow_chord(a, b, c, d) {
        return None;
    }
    shoulder_fit(a, b, c, d)
        .or_else(|| shoulder_fit(d, c, b, a))
        .or_else(|| arc_fit(a, b, c, d))
        .or_else(|| arc_fit(d, c, b, a))
}

fn corner_parameters(corner: &[Cubic]) -> Option<(Point, f64, f64)> {
    let (start_horizontal, _) = corner_axes(corner)?;
    let (a, _, _, _) = corner[0];
    let (_, _, _, d) = *corner.last()?;
    // The outer tangents lie on the rectangle edges, so their constant
    // coordinates are the sharp corner even when a float32 anchor is a ulp off.
    let x = if start_horizontal { d.x } else { a.x };
    let y = if start_horizontal { a.y } else { d.y };
    let mut radius = None;
    let mut smoothing = 0_f64;
    for (a, b, c, d) in corner {
        let (fit_smoothing, fit_radius) = fit_cubic(*a, *b, *c, *d)?;
        let quantized = quantize_f32(fit_radius);
        if quantized < 0.25 {
            return None;
        }
        if let Some(previous) = radius {
            if previous != quantized {
                return None;
            }
        } else {
            radius = Some(quantized);
        }
        smoothing = smoothing.max(quantize_f32(fit_smoothing));
    }
    Some((Point::new(x, y), radius?, smoothing))
}

fn rectangle_extent(path: &Path) -> Option<(f64, f64)> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut saw = false;
    for command in &path.commands {
        let point = match *command {
            Command::Move(p) | Command::Line(p) => p,
            Command::Cubic(_, _, p) => p,
            Command::Close => continue,
            _ => return None,
        };
        min_x = min_x.min(point.x);
        min_y = min_y.min(point.y);
        max_x = max_x.max(point.x);
        max_y = max_y.max(point.y);
        saw = true;
    }
    if !saw || min_x.abs() > 1e-3 || min_y.abs() > 1e-3 || max_x <= min_x || max_y <= min_y {
        return None;
    }
    Some((max_x, max_y))
}

fn cubic_controls(path: &Path) -> Option<Vec<Cubic>> {
    let mut pen = Point::default();
    let mut controls = Vec::new();
    for command in &path.commands {
        match *command {
            Command::Move(p) | Command::Line(p) => pen = p,
            Command::Cubic(b, c, d) => {
                controls.push((pen, b, c, d));
                pen = d;
            }
            Command::Close => {}
            _ => return None,
        }
    }
    Some(controls)
}

fn cubic_drift(source: &[Cubic], built: &[Cubic]) -> Option<f64> {
    if source.len() != built.len() || source.is_empty() {
        return None;
    }
    let mut used = vec![false; built.len()];
    let mut worst = 0_f64;
    for (a, b, c, d) in source {
        let mut best = f64::INFINITY;
        let mut index = 0;
        for (candidate, (e, f, g, h)) in built.iter().enumerate() {
            if used[candidate] {
                continue;
            }
            let forward = (*a - *e)
                .length()
                .max((*b - *f).length())
                .max((*c - *g).length())
                .max((*d - *h).length());
            let reverse = (*a - *h)
                .length()
                .max((*b - *g).length())
                .max((*c - *f).length())
                .max((*d - *e).length());
            let drift = forward.min(reverse);
            if drift < best {
                best = drift;
                index = candidate;
            }
        }
        if !best.is_finite() {
            return None;
        }
        used[index] = true;
        worst = worst.max(best);
    }
    Some(worst)
}

fn controls_follow_chord(a: Point, b: Point, c: Point, d: Point) -> bool {
    let chord = d - a;
    let length = chord.length();
    if length < 1e-6 {
        return true;
    }
    let limit = (1e-4 * length).max(1e-4);
    let distance = |p: Point| {
        let t = ((p - a).dot(chord) / chord.dot(chord)).clamp(0., 1.);
        (p - (a + chord * t)).length()
    };
    distance(b) <= limit && distance(c) <= limit
}

fn rotate(point: Point, angle: f64) -> Point {
    let (sin, cos) = angle.sin_cos();
    Point::new(cos * point.x - sin * point.y, sin * point.x + cos * point.y)
}

fn shoulder_fit(a: Point, b: Point, c: Point, d: Point) -> Option<(f64, f64)> {
    let tangent = b - a;
    if tangent.length() < 1e-6 {
        return None;
    }
    let angle = -std::f64::consts::FRAC_PI_2 - tangent.y.atan2(tangent.x);
    let map = |point: Point| rotate(point - a, angle);
    let (b, c, d) = (map(b), map(c), map(d));
    if b.x.abs() > 1e-3 || b.y >= -1e-5 {
        return None;
    }
    for mirror in [1., -1.] {
        let (c, d) = (Point::new(c.x * mirror, c.y), Point::new(d.x * mirror, d.y));
        if c.x.abs() > 1e-3 || d.x <= 1e-4 {
            continue;
        }
        let handle = -b.y;
        let cc = c.y - d.y;
        if handle <= 0. || cc <= 1e-4 {
            continue;
        }
        if (handle - 2. * (-d.y - cc) / 3.).abs() > 1e-3 * handle {
            continue;
        }
        let theta = (d.x / cc).atan();
        let smoothing = theta / std::f64::consts::FRAC_PI_4;
        if !(1e-3..1.0001).contains(&smoothing) {
            continue;
        }
        let (sin, cos) = theta.sin_cos();
        let radius = d.x * (1. + cos) / (sin * sin);
        if !radius.is_finite() || radius < 0.25 {
            continue;
        }
        let end = radius * (1. - sin);
        let consumed = (1. + smoothing) * radius;
        if ((end - consumed) - d.y).abs() > 1e-3 * radius {
            continue;
        }
        let smoothing = smoothing.clamp(0., 1.);
        let expected = shoulder_cubic(radius, smoothing);
        let scale = radius.max(1.);
        let (b_expected, c_expected, d_expected) = (
            expected.1 - expected.0,
            expected.2 - expected.0,
            expected.3 - expected.0,
        );
        if (b - b_expected)
            .length()
            .max((c - c_expected).length())
            .max((d - d_expected).length())
            > 2e-3 * scale
        {
            continue;
        }
        return Some((smoothing, radius));
    }
    None
}

fn shoulder_cubic(radius: f64, smoothing: f64) -> (Point, Point, Point, Point) {
    let theta = smoothing * std::f64::consts::FRAC_PI_4;
    let (sin, cos) = theta.sin_cos();
    let d = radius * sin * sin / (1. + cos);
    let c = radius * sin * cos / (1. + cos);
    let end = radius * (1. - sin);
    let consumed = (1. + smoothing) * radius;
    let handle = 2. * (consumed - end - c) / 3.;
    (
        Point::new(0., consumed),
        Point::new(0., consumed - handle),
        Point::new(0., end + c),
        Point::new(d, end),
    )
}

// Independent of the document, transform and curve. Keep the original
// evaluation order for the radius-dependent products below.
struct ArcCandidate {
    smoothing: f64,
    sin: f64,
    cos: f64,
    factor: f64,
    handle: f64,
}

fn arc_candidate(index: usize) -> ArcCandidate {
    let smoothing = (index + 1) as f64 / 80.;
    let theta = smoothing * std::f64::consts::FRAC_PI_4;
    let (sin, cos) = theta.sin_cos();
    ArcCandidate {
        smoothing,
        sin,
        cos,
        factor: (1. - sin) - sin * sin / (1. + cos),
        handle: 4. / 3. * ((std::f64::consts::FRAC_PI_2 - 2. * theta) / 4.).tan(),
    }
}

static ARC_CANDIDATES: std::sync::LazyLock<[ArcCandidate; 79]> =
    std::sync::LazyLock::new(|| std::array::from_fn(arc_candidate));

fn arc_fit(a: Point, b: Point, c: Point, d: Point) -> Option<(f64, f64)> {
    let chord = d - a;
    let distance = chord.length();
    if distance < 0.05 {
        return None;
    }
    let angle = -std::f64::consts::FRAC_PI_4 - chord.y.atan2(chord.x);
    let map = |point: Point| rotate(point - a, angle);
    let (b, c, d) = (map(b), map(c), map(d));
    if d.x <= 0. || (d.x + d.y).abs() > 1e-2 * distance {
        return None;
    }
    // Fitted smoothing can collapse to a quarter circle while the authored
    // value stays positive. That cubic still carries the Arc(0) residual.
    let radius = distance / std::f64::consts::SQRT_2;
    let kappa = 4. / 3. * std::f64::consts::FRAC_PI_8.tan();
    let k = kappa * radius;
    let quarter_error = (b - Point::new(0., -k))
        .length()
        .max((c - Point::new(radius - k, -radius)).length())
        .max((d - Point::new(radius, -radius)).length());
    if radius >= 0.25 && quarter_error <= 2e-3 * radius.max(1.) {
        return Some((0., radius));
    }
    let mut best: Option<(f64, f64, f64)> = None;
    let limit = 2e-3 * distance.max(1.);
    for &ArcCandidate {
        smoothing,
        sin,
        cos,
        factor,
        handle,
    } in ARC_CANDIDATES.iter()
    {
        if factor < 1e-4 {
            continue;
        }
        let radius = (distance / std::f64::consts::SQRT_2) / factor;
        if radius < 0.25 {
            continue;
        }
        let k = handle * radius;
        let c1 = Point::new(k * sin, -k * cos);
        // Every accepted candidate has hypot(b - c1) <= limit. Use a
        // deliberately loose component bound to reject clear misses before
        // the three costly software hypots in WASM. Keep the exact ranking,
        // tie order and final threshold for all plausible matches.
        let delta = b - c1;
        if delta.x.abs() > 2. * limit || delta.y.abs() > 2. * limit {
            continue;
        }
        let dd = radius * sin * sin / (1. + cos);
        let end = radius * (1. - sin);
        let c2 = Point::new(end - dd - k * cos, dd - end + k * sin);
        let end_point = Point::new(end - dd, dd - end);
        let error = delta
            .length()
            .max((c - c2).length())
            .max((d - end_point).length());
        if best.is_none_or(|(previous, _, _)| error < previous) {
            best = Some((error, smoothing, radius));
        }
    }
    let (error, smoothing, radius) = best?;
    // The acceptance radius is the chord length, matching the previous gate.
    if error > limit {
        return None;
    }
    Some((smoothing, radius))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same_bits(a: f64, b: f64) -> bool {
        a.to_bits() == b.to_bits()
    }

    fn same_point(a: Point, b: Point) -> bool {
        same_bits(a.x, b.x) && same_bits(a.y, b.y)
    }

    fn same_bias(
        a: &Option<crate::path::SmoothCoverageBias>,
        b: &Option<crate::path::SmoothCoverageBias>,
    ) -> bool {
        use crate::path::SmoothCoverageBias::*;
        match (a, b) {
            (None, None) => true,
            (Some(Arc(x)), Some(Arc(y))) | (Some(Shoulder(x)), Some(Shoulder(y))) => {
                same_bits(*x, *y)
            }
            _ => false,
        }
    }

    fn same_path_bits(actual: &Path, expected: &Path) -> bool {
        if actual.commands.len() != expected.commands.len()
            || actual.coverage_bias.len() != expected.coverage_bias.len()
        {
            return false;
        }
        for (a, b) in actual.commands.iter().zip(&expected.commands) {
            let same = match (a, b) {
                (Command::Move(a), Command::Move(b)) | (Command::Line(a), Command::Line(b)) => {
                    same_point(*a, *b)
                }
                (Command::Quad(a1, b1), Command::Quad(a2, b2)) => {
                    same_point(*a1, *a2) && same_point(*b1, *b2)
                }
                (Command::Cubic(a1, b1, c1), Command::Cubic(a2, b2, c2)) => {
                    same_point(*a1, *a2) && same_point(*b1, *b2) && same_point(*c1, *c2)
                }
                (
                    Command::Arc {
                        center: c1,
                        radius: r1,
                        start: s1,
                        sweep: w1,
                    },
                    Command::Arc {
                        center: c2,
                        radius: r2,
                        start: s2,
                        sweep: w2,
                    },
                ) => {
                    same_point(*c1, *c2)
                        && same_point(*r1, *r2)
                        && same_bits(*s1, *s2)
                        && same_bits(*w1, *w2)
                }
                (Command::SmoothCorner(_), Command::SmoothCorner(_)) => true,
                (Command::Close, Command::Close) => true,
                _ => false,
            };
            if !same {
                return false;
            }
        }
        let biases = actual
            .coverage_bias
            .iter()
            .zip(&expected.coverage_bias)
            .all(|(a, b)| same_bias(a, b));
        if !biases {
            return false;
        }
        match (actual.coverage_center, expected.coverage_center) {
            (None, None) => true,
            (Some(a), Some(b)) => same_point(a, b),
            _ => false,
        }
    }

    fn reference_rectangle(width: f64, height: f64, radii: [f64; 4], smoothing: f64) -> Path {
        let radii = radii.map(|r| r.max(0.));
        let mut path = Path::default();
        let mut bias = Vec::new();
        let push = |path: &mut Path,
                    bias: &mut Vec<Option<crate::path::SmoothCoverageBias>>,
                    command,
                    coverage| {
            path.commands.push(command);
            if smoothing != 0. {
                bias.push(coverage);
            }
        };
        for i in 0..4 {
            let r = radii[i];
            let horizontal = if i == 0 {
                1
            } else if i == 1 {
                0
            } else if i == 2 {
                3
            } else {
                2
            };
            let vertical = 3 - i;
            let limit = if r == 0. {
                0.
            } else {
                (width * r / (r + radii[horizontal])).min(height * r / (r + radii[vertical]))
            };
            let r = r.min(limit);
            let s = if r > 0. {
                smoothing.clamp(0., 1.).min((limit / r - 1.).max(0.))
            } else {
                0.
            };
            let consumed = (1. + s) * r;
            let theta = s * std::f64::consts::FRAC_PI_4;
            let (sin, cos) = theta.sin_cos();
            let d = r * sin * sin / (1. + cos);
            let c = r * sin * cos / (1. + cos);
            let end = r * (1. - sin);
            let b = (consumed - end - c) / 3.;
            let a = 2. * b;
            let k = 4. / 3. * ((std::f64::consts::FRAC_PI_2 - 2. * theta) / 4.).tan() * r;
            let points = [
                Point::new(0., consumed),
                Point::new(0., consumed - a),
                Point::new(0., end + c),
                Point::new(d, end),
                Point::new(d + k * sin, end - k * cos),
                Point::new(end - k * cos, d + k * sin),
                Point::new(end, d),
                Point::new(end + c, 0.),
                Point::new(consumed - a, 0.),
                Point::new(consumed, 0.),
            ];
            let orient = |p: Point| match i {
                0 => p,
                1 => Point::new(width - p.y, p.x),
                2 => Point::new(width - p.x, height - p.y),
                _ => Point::new(p.y, height - p.x),
            };
            let p = points.map(orient);
            push(
                &mut path,
                &mut bias,
                if i == 0 {
                    Command::Move(p[0])
                } else {
                    Command::Line(p[0])
                },
                None,
            );
            if r == 0. {
                continue;
            }
            if smoothing == 0. {
                let center = match i {
                    0 => Point::new(r, r),
                    1 => Point::new(width - r, r),
                    2 => Point::new(width - r, height - r),
                    _ => Point::new(r, height - r),
                };
                push(
                    &mut path,
                    &mut bias,
                    Command::Arc {
                        center,
                        radius: Point::new(r, r),
                        start: std::f64::consts::PI + i as f64 * std::f64::consts::FRAC_PI_2,
                        sweep: std::f64::consts::FRAC_PI_2,
                    },
                    None,
                );
                continue;
            }
            if s > 0. {
                push(
                    &mut path,
                    &mut bias,
                    Command::Cubic(p[1], p[2], p[3]),
                    Some(crate::path::SmoothCoverageBias::Shoulder(s)),
                );
            }
            if s < 1. {
                push(
                    &mut path,
                    &mut bias,
                    Command::Cubic(p[4], p[5], p[6]),
                    Some(crate::path::SmoothCoverageBias::Arc(s)),
                );
            }
            if s > 0. {
                push(
                    &mut path,
                    &mut bias,
                    Command::Cubic(p[7], p[8], p[9]),
                    Some(crate::path::SmoothCoverageBias::Shoulder(s)),
                );
            }
        }
        push(&mut path, &mut bias, Command::Close, None);
        if bias.iter().any(Option::is_some) {
            path.coverage_bias = bias;
            path.coverage_center = Some(Point::new(width * 0.5, height * 0.5));
        }
        path
    }

    #[test]
    fn rectangle_matches_reference_across_valid_inputs() {
        let dimensions = [(120., 80.), (0., 80.), (120., 0.), (0., 0.), (1e-12, 1e-12)];
        let radius_sets = [
            [0.; 4],
            [16.; 4],
            [0.001; 4],
            [16., 0., 8., 20.],
            [40., 0., 0., 0.],
            [-5., 10., -1., 4.],
            [f64::NAN, 4., 5., 6.],
        ];
        let smoothings = [0., 0.5, 1., 1.5];
        for (width, height) in dimensions {
            for radii in radius_sets {
                for smoothing in smoothings {
                    let actual = rectangle(width, height, radii, smoothing);
                    let expected = reference_rectangle(width, height, radii, smoothing);
                    assert!(
                        same_path_bits(&actual, &expected),
                        "rectangle({width}, {height}, {radii:?}, {smoothing}) diverged"
                    );
                }
            }
        }
    }

    #[test]
    fn issue_7990_non_finite_smoothing_overflowing_radii_and_negative_dims_stay_bounded() {
        let assert_all_points_finite_within = |path: &Path, min_x: f64, max_x: f64, min_y: f64, max_y: f64| {
            for cmd in &path.commands {
                let pts: Vec<Point> = match *cmd {
                    Command::Move(p) | Command::Line(p) => vec![p],
                    Command::Quad(a, b) => vec![a, b],
                    Command::Cubic(a, b, c) => vec![a, b, c],
                    Command::Arc { center, radius, .. } => {
                        assert!(radius.x.is_finite() && radius.x >= 0.);
                        assert!(radius.y.is_finite() && radius.y >= 0.);
                        vec![center]
                    }
                    Command::SmoothCorner(_) | Command::Close => vec![],
                };
                for p in pts {
                    assert!(
                        p.x.is_finite()
                            && p.y.is_finite()
                            && p.x >= min_x - 1e-9
                            && p.x <= max_x + 1e-9
                            && p.y >= min_y - 1e-9
                            && p.y <= max_y + 1e-9,
                        "point {p:?} out of bounds [{min_x}, {max_x}] x [{min_y}, {max_y}] in {cmd:?}"
                    );
                }
            }
            for b in path.coverage_bias.iter().flatten() {
                let s = match *b {
                    crate::path::SmoothCoverageBias::Shoulder(s)
                    | crate::path::SmoothCoverageBias::Arc(s) => s,
                };
                assert!(s.is_finite() && (0.0..=1.0).contains(&s), "illegal smoothing bias {s}");
            }
        };

        // 1. NaN / non-finite / negative smoothing normalizes to 0.0 (exact circular arcs).
        let expected_zero = rectangle(100., 100., [10.; 4], 0.);
        for bad_smoothing in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.5] {
            let actual = rectangle(100., 100., [10.; 4], bad_smoothing);
            assert!(same_path_bits(&actual, &expected_zero));
            assert_all_points_finite_within(&actual, 0., 100., 0., 100.);
        }

        // 2. Huge finite radii must not trigger inf / inf = NaN.
        assert_eq!(
            fitted_radii(100., 100., [1e308, 1e308, 0., 0.]),
            [50., 50., 0., 0.]
        );
        for smoothing in [0., 0.6, 1.] {
            let path = rectangle(100., 100., [1e308, 1e308, 0., 0.], smoothing);
            assert_all_points_finite_within(&path, 0., 100., 0., 100.);
        }

        // 3. Infinite / NaN radii fail closed to 0.0 without emitting non-finite commands.
        assert_eq!(
            fitted_radii(100., 100., [f64::INFINITY, 10., f64::NAN, f64::NEG_INFINITY]),
            [0., 10., 0., 0.]
        );
        for smoothing in [0., 0.6, 1.] {
            let path = rectangle(
                100.,
                100.,
                [f64::INFINITY, 10., f64::NAN, f64::NEG_INFINITY],
                smoothing,
            );
            assert_all_points_finite_within(&path, 0., 100., 0., 100.);
        }

        // 4. Negative dimensions never produce negative fitted radii or negative Arc radii.
        assert_eq!(fitted_radii(-10., 100., [20.; 4]), [0.; 4]);
        assert_eq!(fitted_radii(100., -20., [20.; 4]), [0.; 4]);
        let neg_path = rectangle(-10., 100., [20.; 4], 0.);
        assert!(
            !neg_path
                .commands
                .iter()
                .any(|cmd| matches!(cmd, Command::Arc { .. })),
            "negative width must not emit negative-radius arcs: {:?}",
            neg_path.commands
        );
        assert_all_points_finite_within(&neg_path, -10., 0., 0., 100.);

        // 5. Non-finite dimensions fail closed to zero radii and empty path.
        assert_eq!(fitted_radii(f64::NAN, 80., [16.; 4]), [0.; 4]);
        assert_eq!(fitted_radii(f64::INFINITY, 80., [16.; 4]), [0.; 4]);
        assert!(rectangle(f64::NAN, 80., [16.; 4], 0.5).commands.is_empty());
        assert!(rectangle(100., f64::INFINITY, [16.; 4], 0.5).commands.is_empty());
    }

    #[test]
    fn rectangle_plain_and_unsmoothed_commands_are_frozen() {
        let plain = rectangle(120., 80., [0.; 4], 0.);
        assert_eq!(
            plain.commands,
            vec![
                Command::Move(Point::new(0., 0.)),
                Command::Line(Point::new(120., 0.)),
                Command::Line(Point::new(120., 80.)),
                Command::Line(Point::new(0., 80.)),
                Command::Close,
            ]
        );
        assert!(plain.coverage_bias.is_empty());
        assert_eq!(plain.coverage_center, None);

        let rounded = rectangle(100., 60., [10., 20., 30., 40.], 0.);
        assert_eq!(
            rounded.commands,
            vec![
                Command::Move(Point::new(0., 10.)),
                Command::Arc {
                    center: Point::new(10., 10.),
                    radius: Point::new(10., 10.),
                    start: std::f64::consts::PI,
                    sweep: std::f64::consts::FRAC_PI_2,
                },
                Command::Line(Point::new(80., 0.)),
                Command::Arc {
                    center: Point::new(80., 20.),
                    radius: Point::new(20., 20.),
                    start: std::f64::consts::PI + std::f64::consts::FRAC_PI_2,
                    sweep: std::f64::consts::FRAC_PI_2,
                },
                Command::Line(Point::new(100., 30.)),
                Command::Arc {
                    center: Point::new(70., 30.),
                    radius: Point::new(30., 30.),
                    start: std::f64::consts::PI + 2. * std::f64::consts::FRAC_PI_2,
                    sweep: std::f64::consts::FRAC_PI_2,
                },
                Command::Line(Point::new(40., 60.)),
                Command::Arc {
                    center: Point::new(40., 20.),
                    radius: Point::new(40., 40.),
                    start: std::f64::consts::PI + 3. * std::f64::consts::FRAC_PI_2,
                    sweep: std::f64::consts::FRAC_PI_2,
                },
                Command::Close,
            ]
        );
        assert!(rounded.coverage_bias.is_empty());
        assert_eq!(rounded.coverage_center, None);
    }

    #[test]
    fn zero_radii_stay_plain_and_smoothed_paths_record_coverage_bias() {
        for smoothing in [0., 0.5, 1.] {
            let path = rectangle(120., 80., [0.; 4], smoothing);
            assert_eq!(path.commands.len(), 5);
            assert!(path.coverage_bias.is_empty());
            assert_eq!(path.coverage_center, None);
        }
        for smoothing in [0.5, 1.] {
            let path = rectangle(120., 80., [16., 12., 8., 4.], smoothing);
            assert!(!path.coverage_bias.is_empty());
            assert_eq!(path.coverage_center, Some(Point::new(60., 40.)));
            assert!(
                path.commands
                    .iter()
                    .any(|command| matches!(command, Command::Cubic(..)))
            );
        }
    }
}
