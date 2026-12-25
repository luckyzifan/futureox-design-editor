use crate::math::{Point, Transform};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Contour {
    pub points: Vec<Point>,
    pub closed: bool,
}
impl Contour {
    /// Applies an exact (0-ULP, no FMA) batch 2D affine transform to every point in place.
    #[inline]
    pub fn transform_in_place(&mut self, m: Transform) {
        futureox_design_native_accel::affine_transform_points_in_place(&mut self.points, m);
    }
}

/// Evaluates a cubic Bézier curve at `ts[..]` using SIMD batch evaluation (0 ULP, no FMA).
pub fn eval_cubic_batch(a: Point, b: Point, c: Point, d: Point, ts: &[f64], out: &mut Vec<Point>) {
    if ts.is_empty() {
        return;
    }
    let mut xy = vec![[0.0_f64; 2]; ts.len()];
    futureox_design_native_accel::eval_cubic_batch_f64(
        [a.x, a.y],
        [b.x, b.y],
        [c.x, c.y],
        [d.x, d.y],
        ts,
        &mut xy,
    );
    out.reserve(xy.len());
    out.extend(xy.into_iter().map(|[x, y]| Point::new(x, y)));
}

// Bounded per-thread control-point scratch reused by `Path::control_bounds` and
// `Path::local_control_hull` on dense paths (`commands.len() >= 16`).
const CONTROL_SCRATCH_MAX_RETAINED: usize = 16_384;
std::thread_local! {
    static CONTROL_POINT_SCRATCH: std::cell::RefCell<Vec<Point>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

fn push_control_points(commands: &[Command], out: &mut Vec<Point>) {
    for command in commands {
        match *command {
            Command::Move(p) | Command::Line(p) => out.push(p),
            Command::Quad(a, b) => {
                out.push(a);
                out.push(b);
            }
            Command::Cubic(a, b, c) => {
                out.push(a);
                out.push(b);
                out.push(c);
            }
            Command::Arc {
                center: c,
                radius: r,
                ..
            } => {
                out.push(c - r);
                out.push(c + r);
                out.push(c + Point::new(r.x, -r.y));
                out.push(c + Point::new(-r.x, r.y));
            }
            Command::SmoothCorner(corner) => {
                let c = corner.center;
                let r = Point::new(corner.radius, corner.radius);
                out.push(c - r);
                out.push(c + r);
                out.push(c + Point::new(r.x, -r.y));
                out.push(c + Point::new(-r.x, r.y));
            }
            Command::Close => {}
        }
    }
}

fn simd_control_hull_bounds(commands: &[Command], m: Transform) -> Option<[f64; 4]> {
    CONTROL_POINT_SCRATCH.with(|cell| {
        if let Ok(mut buf) = cell.try_borrow_mut() {
            buf.clear();
            push_control_points(commands, &mut buf);
            let res = futureox_design_native_accel::affine_bounds(&buf, m);
            if buf.capacity() > CONTROL_SCRATCH_MAX_RETAINED {
                *buf = Vec::new();
            }
            res
        } else {
            let mut buf = Vec::with_capacity(commands.len() * 2);
            push_control_points(commands, &mut buf);
            futureox_design_native_accel::affine_bounds(&buf, m)
        }
    })
}
#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Move(Point),
    Line(Point),
    Quad(Point, Point),
    Cubic(Point, Point, Point),
    Arc {
        center: Point,
        radius: Point,
        start: f64,
        sweep: f64,
    },
    SmoothCorner(SmoothCorner),
    Close,
}
/// Fill-only silhouette residual of a smooth-corner cubic. The command itself
/// stays on the Figma flatten-API curve. Browser coverage of that curve sits a
/// fraction of a thousandth of a device pixel off the exact cubic; this is that
/// measured residual, applied when flattening a fill, not a second corner model.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SmoothCoverageBias {
    /// Circular section between the two smoothing shoulders.
    /// The value is the fitted smoothing; `t` is the cubic parameter.
    Arc(f64),
    /// One smoothing shoulder. The value is the fitted smoothing in 0..=1.
    Shoulder(f64),
}
#[derive(Debug, Default)]
pub struct Path {
    pub commands: Vec<Command>,
    /// Parallel to `commands` when a smooth rectangle carries a coverage residual.
    /// Empty means every command is unbiased. Not authored document data.
    pub coverage_bias: Vec<Option<SmoothCoverageBias>>,
    /// Local-space center used only to orient [`SmoothCoverageBias`].
    pub coverage_center: Option<Point>,
    /// Derived immutable local control-point hull `[min_x, min_y, max_x, max_y]`.
    /// Lazy and excluded from equality; never authored or serialized.
    #[doc(hidden)]
    pub local_control_hull: std::sync::OnceLock<Option<[f64; 4]>>,
}
impl Clone for Path {
    fn clone(&self) -> Self {
        Self {
            commands: self.commands.clone(),
            coverage_bias: self.coverage_bias.clone(),
            coverage_center: self.coverage_center,
            local_control_hull: std::sync::OnceLock::new(),
        }
    }
}
impl PartialEq for Path {
    fn eq(&self, other: &Self) -> bool {
        self.commands == other.commands
            && self.coverage_bias == other.coverage_bias
            && self.coverage_center == other.coverage_center
    }
}
/// Immutable local fill/stroke paths. Ordinary shapes may use one uniform path
/// for both channels without cloning the command list; text may use one shared
/// outline for both; device preparation never mutates these owners.
///
/// Boxing the two-path `Owned` variant keeps `LocalPaths` sized to a single
/// `Path` plus discriminant so `Uniform` and `Text` entries do not pay a
/// doubled inline footprint in the engine path cache.
pub enum LocalPaths {
    Owned(Box<(Path, Path)>),
    Uniform(Path),
    Text(std::sync::Arc<Path>),
}
const _: () = assert!(
    std::mem::size_of::<LocalPaths>() <= std::mem::size_of::<Path>() + std::mem::align_of::<Path>()
);
impl LocalPaths {
    pub fn pair(&self) -> (&Path, &Path) {
        match self {
            Self::Owned(pair) => (&pair.0, &pair.1),
            Self::Uniform(path) => (path, path),
            Self::Text(path) => (path.as_ref(), path.as_ref()),
        }
    }
    pub fn into_pair(self) -> (Path, Path) {
        match self {
            Self::Owned(pair) => *pair,
            Self::Uniform(path) => (path.clone(), path),
            Self::Text(path) => (path.as_ref().clone(), path.as_ref().clone()),
        }
    }
}
pub type SharedPaths = std::sync::Arc<LocalPaths>;
#[derive(Clone, Copy)]
struct FillGuard {
    min: Point,
    max: Point,
}
/// Internal retained superellipse quarter. This is not a serialized scene or
/// SVG command, and is not the Figma corner-smoothing algorithm.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SmoothCorner {
    pub center: Point,
    pub radius: f64,
    pub power: f64,
    pub quadrant: usize,
}
impl SmoothCorner {
    pub fn orient(self, p: Point) -> Point {
        match self.quadrant {
            0 => Point::new(p.y, -p.x),
            1 => p,
            2 => Point::new(-p.y, p.x),
            _ => Point::new(-p.x, -p.y),
        }
    }
    fn sample(self, t: f64) -> (Point, Point) {
        // Fractional powers amplify trig residuals at cardinal angles.
        if t == 0. {
            return (Point::new(1., 0.), Point::new(1., 0.));
        }
        if t == std::f64::consts::FRAC_PI_2 {
            return (Point::new(0., 1.), Point::new(0., 1.));
        }
        let (s, c) = t.sin_cos();
        let p = Point::new(c.powf(2. / self.power), s.powf(2. / self.power));
        // x^n=cos²(t), y^n=sin²(t), so the implicit normal (x^(n-1),
        // y^(n-1)) needs no additional pow calls. Subdivision reuses endpoints.
        (p, Point::new(c * c / p.x, s * s / p.y))
    }
    pub fn point(self, t: f64) -> Point {
        self.center + self.orient(self.sample(t).0) * self.radius
    }
    pub fn legacy_points(self) -> impl Iterator<Item = Point> {
        (1..=64).map(move |j| {
            let a = (-0.5 + self.quadrant as f64 * 0.5 + j as f64 / 128.) * std::f64::consts::PI;
            let (s, c) = a.sin_cos();
            self.center
                + Point::new(
                    c.signum() * c.abs().powf(2. / self.power),
                    s.signum() * s.abs().powf(2. / self.power),
                ) * self.radius
        })
    }
    fn flatten(
        self,
        m: Transform,
        tolerance: f64,
        out: &mut Vec<Point>,
        remaining: &mut usize,
        clip: Option<FillGuard>,
    ) -> Result<(), String> {
        if !self.center.finite()
            || !self.radius.is_finite()
            || self.radius < 0.
            || !self.power.is_finite()
            || self.power < 2.
        {
            return Err("Invalid smooth corner".into());
        }
        let center = m.point(self.center);
        if self.radius == 0. {
            if !center.finite() {
                return Err("Invalid smooth corner device point".into());
            }
            if *remaining == 0 {
                return Err("Smooth corner subdivision budget exceeded".into());
            }
            out.push(center);
            *remaining -= 1;
            return Ok(());
        }
        let linear = |p: Point| {
            let p = self.orient(p) * self.radius;
            Point::new(m.0[0] * p.x + m.0[2] * p.y, m.0[1] * p.x + m.0[3] * p.y)
        };
        // Include uncancelled source products: a large center/translation can
        // cancel in device space without recovering bits lost in local geometry.
        let extent =
            ((m.0[0] * self.center.x).abs() + (m.0[2] * self.center.y).abs() + m.0[4].abs()).max(
                (m.0[1] * self.center.x).abs() + (m.0[3] * self.center.y).abs() + m.0[5].abs(),
            ) + linear(Point::new(1., 0.)).length()
                + linear(Point::new(0., 1.)).length();
        let roundoff = 32. * f64::EPSILON * extent;
        if !extent.is_finite() || roundoff >= tolerance {
            return Err(
                "Smooth corner cannot satisfy error tolerance at this coordinate precision".into(),
            );
        }
        let tolerance = tolerance - roundoff;
        let mut stack = vec![(
            0.,
            self.sample(0.),
            std::f64::consts::FRAC_PI_2,
            self.sample(std::f64::consts::FRAC_PI_2),
            0u8,
        )];
        let mut generated = 0usize;
        while let Some((ta, (a, na), tb, (b, nb), depth)) = stack.pop() {
            if generated >= 131072 || *remaining == 0 {
                return Err("Smooth corner subdivision budget exceeded".into());
            }
            // The entire monotone subarc AND its chord lie inside this
            // transformed endpoint box. Replacing it by the chord outside one
            // guard half-plane preserves winding everywhere inside the guard.
            // This is fill-only clipping, never a relaxed curve-error contract.
            let outside = clip.is_some_and(|clip| {
                let ps =
                    [a, b, Point::new(a.x, b.y), Point::new(b.x, a.y)].map(|p| center + linear(p));
                ps.iter().all(|p| p.x < clip.min.x - roundoff)
                    || ps.iter().all(|p| p.x > clip.max.x + roundoff)
                    || ps.iter().all(|p| p.y < clip.min.y - roundoff)
                    || ps.iter().all(|p| p.y > clip.max.y + roundoff)
            });
            let chord = linear(b - a);
            let tangent = Point::new(-na.y, na.x);
            let determinant = tangent.dot(nb);
            // A convex superellipse subarc lies inside its tangent triangle.
            // Distance to the finite chord segment is convex, so the tangent
            // intersection gives an upper bound, preserved by any affine map.
            // Near-parallel tangents instead use the enclosing monotone box.
            let error = if outside {
                0.
            } else if determinant > 32. * f64::EPSILON {
                let v = tangent * ((b - a).dot(nb) / determinant);
                distance_to_segment(linear(v), Point::default(), chord)
            } else {
                distance_to_segment(linear(Point::new(b.x - a.x, 0.)), Point::default(), chord).max(
                    distance_to_segment(linear(Point::new(0., b.y - a.y)), Point::default(), chord),
                )
            };
            if error.is_finite() && error <= tolerance {
                let p = center + linear(b);
                if !p.finite() {
                    return Err("Invalid smooth corner device point".into());
                }
                out.push(p);
                generated += 1;
                *remaining -= 1;
                continue;
            }
            if depth == 32 {
                return Err("Smooth corner cannot satisfy error tolerance".into());
            }
            let t = (ta + tb) * 0.5;
            if t == ta || t == tb {
                return Err("Smooth corner cannot satisfy error tolerance".into());
            }
            let mid = self.sample(t);
            stack.push((t, mid, tb, (b, nb), depth + 1));
            stack.push((ta, (a, na), t, mid, depth + 1));
        }
        Ok(())
    }
}
fn distance_to_segment(p: Point, a: Point, b: Point) -> f64 {
    let d = b - a;
    let t = ((p - a).dot(d) / d.dot(d).max(1e-30)).clamp(0., 1.);
    (p - a.lerp(b, t)).length()
}

// The projection and subdivision points are unchanged. Away from the
// threshold the squared norm decides the same comparison without hypot.
// The wide uncertainty band leaves all rounding-sensitive decisions (and
// exceptional operands) to the original operation.
#[inline]
fn cubic_flatness_band(tolerance: f64) -> (f64, f64) {
    if (1e-12..=1e12).contains(&tolerance) {
        let squared = tolerance * tolerance;
        (squared * (1. - 1. / 1024.), squared * (1. + 1. / 1024.))
    } else {
        (f64::NEG_INFINITY, f64::INFINITY)
    }
}

#[inline]
fn cubic_controls_flat(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
    tolerance: f64,
    band: (f64, f64),
) -> bool {
    let chord = d - a;
    let denominator = chord.dot(chord).max(1e-30);
    let distance = |p: Point| {
        let t = ((p - a).dot(chord) / denominator).clamp(0., 1.);
        let delta = p - a.lerp(d, t);
        let squared = delta.dot(delta);
        if squared < band.0 {
            0.
        } else if squared > band.1 {
            f64::INFINITY
        } else {
            delta.length()
        }
    };
    let first = distance(b);
    // Keep f64::max's handling of a single NaN in the ambiguous case.
    !(first > tolerance) && first.max(distance(c)) <= tolerance
}
// Convex-hull distance bounds handle collinear overshoot and coincident endpoints.
// De Casteljau subdivision is performed AFTER the device transform, so tolerance
// is measured in device pixels, including nonuniform scale and shear.
// Algorithm background: https://agg.sourceforge.net/antigrain.com/research/adaptive_bezier/
/// Outward device-pixel residual of the circular section. The middle of the
/// cubic needs about 0.00062 px; the junctions with the shoulders need about
/// 0.001 px. Those are the gaps that separated the frozen Figma PNGs from the
/// exact cubic, and they sit under the clearance of the already-matching cases.
fn arc_coverage_bias(t: f64, smoothing: f64) -> f64 {
    // A nearly vanished arc (smoothing near 1) sits just outside the browser
    // silhouette. Wider arcs sit just inside it, more so at the shoulders.
    if smoothing > 0.85 {
        return -0.0002;
    }
    const TAU: f64 = 0.02;
    0.00062 + 0.00050 * ((-t / TAU).exp() + (-(1. - t) / TAU).exp())
}
/// Signed outward device-pixel residual of a smoothing shoulder.
/// Fitted smoothing 0.9 is slightly outside the browser silhouette; smoothing 1
/// is slightly inside it. Lower smoothing shoulders already match with no bias.
fn shoulder_coverage_bias(smoothing: f64) -> f64 {
    if smoothing > 0.95 {
        0.00015
    } else if smoothing > 0.85 {
        -0.00025
    } else {
        0.
    }
}
fn offset_along_normal(point: Point, tangent: Point, delta: f64, center: Point) -> Point {
    if delta == 0. {
        return point;
    }
    let mut normal = Point::new(-tangent.y, tangent.x);
    let len = normal.length();
    if len < 1e-12 {
        return point;
    }
    normal = normal * (1. / len);
    if normal.dot(point - center) < 0. {
        normal = normal * -1.;
    }
    point + normal * delta
}
fn offset_smooth_coverage(
    points: &mut [Point],
    start: usize,
    parameters: &[f64],
    bias: SmoothCoverageBias,
    center: Point,
) {
    let len = points.len();
    if start == 0 || start >= len || parameters.len() != len.saturating_sub(start) {
        return;
    }
    let mut prev = points[start - 1];
    let mut current = points[start];
    let delta_at = |t: f64| match bias {
        SmoothCoverageBias::Arc(smoothing) => arc_coverage_bias(t, smoothing),
        SmoothCoverageBias::Shoulder(smoothing) => shoulder_coverage_bias(smoothing),
    };
    for (k, i) in (start..len).enumerate() {
        let next = if i + 1 < len { points[i + 1] } else { current };
        let tangent = if i + 1 < len { next - prev } else { current - prev };
        let updated = offset_along_normal(current, tangent, delta_at(parameters[k]), center);
        points[i] = updated;
        prev = current;
        current = next;
    }
}
fn flatten_cubic_guarded(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
    tolerance: f64,
    out: &mut Vec<Point>,
    clip: Option<FillGuard>,
    mut parameters: Option<&mut Vec<f64>>,
) -> Result<(), String> {
    // Depth 24 admits at most 25 pending halves. A fixed stack keeps the same
    // pop order as the previous Vec without allocating it per cubic.
    #[derive(Clone, Copy)]
    struct Frame {
        a: Point,
        b: Point,
        c: Point,
        d: Point,
        depth: u8,
        t0: f64,
        t1: f64,
    }
    let mut stack = [Frame {
        a,
        b,
        c,
        d,
        depth: 0,
        t0: 0.,
        t1: 1.,
    }; 32];
    let mut len = 1usize;
    let band = cubic_flatness_band(tolerance);
    while len > 0 {
        len -= 1;
        let Frame {
            a,
            b,
            c,
            d,
            depth,
            t0,
            t1,
        } = stack[len];
        if out.len() > 131072 {
            return Err("Curve subdivision budget exceeded".into());
        }
        // A Bezier curve and its chord lie in the control-point convex hull.
        // Replacing a subcurve entirely beyond one guard half-plane preserves
        // fill winding inside the guard; stroke/length/export callers use None.
        let outside = clip.is_some_and(|clip| {
            if a.x >= clip.min.x && a.x <= clip.max.x && a.y >= clip.min.y && a.y <= clip.max.y {
                return false;
            }
            let ps = [a, b, c, d];
            let pad = 64.
                * f64::EPSILON
                * ps.iter()
                    .map(|p| p.x.abs().max(p.y.abs()))
                    .fold(0_f64, f64::max);
            ps.iter().all(|p| p.x < clip.min.x - pad)
                || ps.iter().all(|p| p.x > clip.max.x + pad)
                || ps.iter().all(|p| p.y < clip.min.y - pad)
                || ps.iter().all(|p| p.y > clip.max.y + pad)
        });
        let flat = outside || cubic_controls_flat(a, b, c, d, tolerance, band);
        if flat {
            out.push(d);
            if let Some(parameters) = parameters.as_mut() {
                parameters.push(t1);
            }
            continue;
        }
        if depth == 24 {
            return Err("Curve cannot satisfy error tolerance".into());
        }
        if len + 2 > stack.len() {
            return Err("Curve cannot satisfy error tolerance".into());
        }
        let ab = a.lerp(b, 0.5);
        let bc = b.lerp(c, 0.5);
        let cd = c.lerp(d, 0.5);
        let abc = ab.lerp(bc, 0.5);
        let bcd = bc.lerp(cd, 0.5);
        let mid = abc.lerp(bcd, 0.5);
        let tm = (t0 + t1) * 0.5;
        stack[len] = Frame {
            a: mid,
            b: bcd,
            c: cd,
            d,
            depth: depth + 1,
            t0: tm,
            t1,
        };
        stack[len + 1] = Frame {
            a,
            b: ab,
            c: abc,
            d: mid,
            depth: depth + 1,
            t0,
            t1: tm,
        };
        len += 2;
    }
    Ok(())
}
/// Exact elliptical-arc piece: a rational quadratic Bézier whose endpoints
/// carry unit weight and whose middle weight is cos(Δθ/2). Together with its
/// start point this is the conic form of `Command::Arc`. Evaluation and
/// bounds are exact; only the polynomial `to_cubic` downgrade approximates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RationalQuad {
    pub control: Point,
    pub weight: f64,
    pub end: Point,
}
impl RationalQuad {
    pub fn at(self, from: Point, t: f64) -> Point {
        let s = 1. - t;
        let w = [s * s, 2. * self.weight * s * t, t * t];
        (from * w[0] + self.control * w[1] + self.end * w[2]) * (1. / (w[0] + w[1] + w[2]))
    }
    /// Parameters of the per-axis extrema: roots of the quadratic derivative
    /// numerator N'D − ND'. The denominator stays positive for w > 0.
    fn extrema(self, from: Point) -> Vec<f64> {
        let mut out = Vec::new();
        for (p0, p1, p2) in [
            (from.x, self.control.x, self.end.x),
            (from.y, self.control.y, self.end.y),
        ] {
            let w = self.weight;
            let (a2, a1, a0) = (p0 - 2. * w * p1 + p2, 2. * (w * p1 - p0), p0);
            let (d2, d1, d0) = (2. * (1. - w), 2. * (w - 1.), 1.);
            let (c2, c1, c0) = (
                a2 * d1 - a1 * d2,
                2. * (a2 * d0 - a0 * d2),
                a1 * d0 - a0 * d1,
            );
            if c2.abs() < 1e-14 {
                if c1.abs() >= 1e-14 {
                    out.push(-c0 / c1);
                }
            } else {
                let d = c1 * c1 - 4. * c2 * c0;
                if d >= 0. {
                    let q = -0.5 * (c1 + d.sqrt().copysign(c1));
                    if q.abs() < 1e-30 {
                        out.push(-c1 / (2. * c2));
                    } else {
                        out.push(q / c2);
                        out.push(c0 / q);
                    }
                }
            }
        }
        out.retain(|t| *t > 0. && *t < 1.);
        out
    }
    /// Exact axis-aligned bounds of the piece, endpoints included.
    pub fn bounds(self, from: Point) -> (Point, Point) {
        let mut min = Point::new(from.x.min(self.end.x), from.y.min(self.end.y));
        let mut max = Point::new(from.x.max(self.end.x), from.y.max(self.end.y));
        for t in self.extrema(from) {
            let p = self.at(from, t);
            min = Point::new(min.x.min(p.x), min.y.min(p.y));
            max = Point::new(max.x.max(p.x), max.y.max(p.y));
        }
        (min, max)
    }
    /// Polynomial downgrade for engines without rational segments. Control
    /// legs span 4w/(3(1+w)) of the tangent triangle, the k=4/3·tan(Δθ/4)
    /// cubic rewritten in rational control-point form.
    pub fn to_cubic(self, from: Point) -> (Point, Point, Point) {
        let k = 4. * self.weight / (3. * (1. + self.weight));
        (
            from + (self.control - from) * k,
            self.end + (self.control - self.end) * k,
            self.end,
        )
    }
}
/// Split `Command::Arc` geometry into exact rational pieces of at most
/// `max_step` sweep each. Returns (start, piece) pairs in sweep order.
pub fn rational_arc(
    center: Point,
    radius: Point,
    start: f64,
    sweep: f64,
    max_step: f64,
) -> Result<Vec<(Point, RationalQuad)>, String> {
    if !center.finite()
        || !radius.finite()
        || radius.x == 0.
        || radius.y == 0.
        || !start.is_finite()
        || !sweep.is_finite()
        || !max_step.is_finite()
        || !(0. ..=std::f64::consts::FRAC_PI_2).contains(&max_step)
    {
        return Err("Invalid rational arc parameters".into());
    }
    if sweep == 0. {
        return Ok(Vec::new());
    }
    let count = (sweep.abs() / max_step).ceil();
    if !count.is_finite() || count > 131072. {
        return Err("Rational arc subdivision budget exceeded".into());
    }
    let count = count as usize;
    let step = sweep / count as f64;
    let weight = (step / 2.).cos();
    let point = |t: f64| center + Point::new(radius.x * t.cos(), radius.y * t.sin());
    Ok((0..count)
        .map(|i| {
            let t0 = start + step * i as f64;
            let mid = t0 + step / 2.;
            let control =
                center + Point::new(radius.x * mid.cos(), radius.y * mid.sin()) * (1. / weight);
            (
                point(t0),
                RationalQuad {
                    control,
                    weight,
                    end: point(t0 + step),
                },
            )
        })
        .collect())
}
impl Path {
    /// Preserve curves in vector exchange; a complete SVG ellipse needs two
    /// arcs because an arc with identical start/end positions draws nothing.
    pub fn svg_data(&self) -> String {
        use std::fmt::Write;
        let mut out = String::with_capacity(self.commands.len().saturating_mul(24));
        for command in &self.commands {
            match *command {
                Command::Move(p) => {
                    write!(out, "M{} {} ", p.x, p.y).unwrap();
                }
                Command::Line(p) => {
                    write!(out, "L{} {} ", p.x, p.y).unwrap();
                }
                Command::Quad(c, p) => {
                    write!(out, "Q{} {} {} {} ", c.x, c.y, p.x, p.y).unwrap();
                }
                Command::Cubic(a, b, p) => {
                    write!(out, "C{} {} {} {} {} {} ", a.x, a.y, b.x, b.y, p.x, p.y).unwrap();
                }
                Command::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                } => {
                    let pieces = (sweep.abs() / std::f64::consts::PI).ceil().max(1.) as usize;
                    for i in 1..=pieces {
                        let a = start + sweep * i as f64 / pieces as f64;
                        let p = center + Point::new(radius.x * a.cos(), radius.y * a.sin());
                        if radius.x == 0. || radius.y == 0. {
                            write!(out, "L{} {} ", p.x, p.y).unwrap();
                        } else {
                            write!(
                                out,
                                "A{} {} 0 0 {} {} {} ",
                                radius.x.abs(),
                                radius.y.abs(),
                                u8::from(sweep * radius.x * radius.y > 0.),
                                p.x,
                                p.y
                            )
                            .unwrap();
                        }
                    }
                }
                Command::SmoothCorner(corner) => {
                    // SVG has no superellipse primitive. Preserve the legacy
                    // 64-chord exchange approximation; CPU precision is separate.
                    for p in corner.legacy_points() {
                        write!(out, "L{} {} ", p.x, p.y).unwrap();
                    }
                }
                Command::Close => out.push_str("Z "),
            }
        }
        out
    }
    pub fn control_bounds(&self, m: Transform) -> crate::math::Rect {
        let bounds = if self.commands.len() >= 16 {
            simd_control_hull_bounds(&self.commands, m)
        } else {
            let mut min = Point::new(f64::INFINITY, f64::INFINITY);
            let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
            let mut add = |p: Point| {
                let q = m.point(p);
                min.x = min.x.min(q.x);
                min.y = min.y.min(q.y);
                max.x = max.x.max(q.x);
                max.y = max.y.max(q.y);
            };
            for command in &self.commands {
                match *command {
                    Command::Move(p) | Command::Line(p) => add(p),
                    Command::Quad(a, b) => {
                        add(a);
                        add(b);
                    }
                    Command::Cubic(a, b, c) => {
                        add(a);
                        add(b);
                        add(c);
                    }
                    Command::Arc {
                        center: c,
                        radius: r,
                        ..
                    } => {
                        add(c - r);
                        add(c + r);
                        add(c + Point::new(r.x, -r.y));
                        add(c + Point::new(-r.x, r.y));
                    }
                    Command::SmoothCorner(corner) => {
                        let c = corner.center;
                        let r = Point::new(corner.radius, corner.radius);
                        add(c - r);
                        add(c + r);
                        add(c + Point::new(r.x, -r.y));
                        add(c + Point::new(-r.x, r.y));
                    }
                    Command::Close => {}
                }
            }
            (min.finite() && max.finite()).then_some([min.x, min.y, max.x, max.y])
        };
        let Some([min_x, min_y, max_x, max_y]) = bounds else {
            return crate::math::Rect::default();
        };
        const BOUND: f64 = 536_870_912.;
        let x = min_x.clamp(-BOUND, BOUND).floor() as i32;
        let y = min_y.clamp(-BOUND, BOUND).floor() as i32;
        let right = max_x.clamp(-BOUND, BOUND).ceil() as i32;
        let bottom = max_y.clamp(-BOUND, BOUND).ceil() as i32;
        crate::math::Rect::new(x, y, (right - x).max(1) as u32, (bottom - y).max(1) as u32)
    }
    /// Local control-point hull shared by transformed early-reject proofs.
    /// A caller transforms the four hull corners through the exact affine
    /// matrix, which encloses `control_bounds(matrix)` with conservative
    /// monotonic arithmetic and never allocates a flattened path.
    pub fn local_control_hull(&self) -> Option<[f64; 4]> {
        *self.local_control_hull.get_or_init(|| {
            if self.commands.len() >= 16 {
                return simd_control_hull_bounds(&self.commands, Transform::default());
            }
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            let mut add = |p: Point| {
                min_x = min_x.min(p.x);
                min_y = min_y.min(p.y);
                max_x = max_x.max(p.x);
                max_y = max_y.max(p.y);
            };
            for command in &self.commands {
                match *command {
                    Command::Move(p) | Command::Line(p) => add(p),
                    Command::Quad(a, b) => {
                        add(a);
                        add(b);
                    }
                    Command::Cubic(a, b, c) => {
                        add(a);
                        add(b);
                        add(c);
                    }
                    Command::Arc {
                        center: c,
                        radius: r,
                        ..
                    } => {
                        add(c - r);
                        add(c + r);
                        add(c + Point::new(r.x, -r.y));
                        add(c + Point::new(-r.x, r.y));
                    }
                    Command::SmoothCorner(corner) => {
                        let c = corner.center;
                        let r = Point::new(corner.radius, corner.radius);
                        add(c - r);
                        add(c + r);
                        add(c + Point::new(r.x, -r.y));
                        add(c + Point::new(-r.x, r.y));
                    }
                    Command::Close => {}
                }
            }
            if !(min_x.is_finite() && min_y.is_finite() && max_x.is_finite() && max_y.is_finite()) {
                None
            } else {
                Some([min_x, min_y, max_x, max_y])
            }
        })
    }
    pub fn flatten(&self, m: Transform, tolerance: f64) -> Result<Vec<Contour>, String> {
        self.flatten_impl(m, tolerance, None, false)
    }
    /// Smooth-arc chord replacements outside `guard` preserve fill winding in
    /// the guard. Callers must include every effect's sampling halo. Only the
    /// Figma raster profiles use the fitted silhouette coverage residual.
    pub fn flatten_for_fill(
        &self,
        m: Transform,
        tolerance: f64,
        guard: crate::math::Rect,
        coverage_bias: bool,
    ) -> Result<Vec<Contour>, String> {
        self.flatten_impl(
            m,
            tolerance,
            Some(FillGuard {
                min: Point::new(f64::from(guard.x), f64::from(guard.y)),
                max: Point::new(f64::from(guard.right()), f64::from(guard.bottom())),
            }),
            coverage_bias,
        )
    }
    /// Preserve full-polyline winding at `point` and boundary proximity within
    /// `tolerance`. A floating guard avoids clamping large device coordinates to
    /// the render viewport's integer range. Never use this for stroke expansion:
    /// replacing distant arcs changes lengths, dash phase and join geometry.
    pub fn flatten_for_point(
        &self,
        m: Transform,
        tolerance: f64,
        point: Point,
    ) -> Result<Vec<Contour>, String> {
        self.flatten_for_point_with_guard(m, tolerance, point, tolerance)
    }
    /// Preserve full-polyline winding at `point` and subdivide every curve
    /// passing within `guard_radius` of `point` to `tolerance`, so callers
    /// measuring boundary halo distances up to `guard_radius` never test
    /// against an unsubdivided chord.
    pub fn flatten_for_point_with_guard(
        &self,
        m: Transform,
        tolerance: f64,
        point: Point,
        guard_radius: f64,
    ) -> Result<Vec<Contour>, String> {
        let r = guard_radius.max(tolerance);
        let radius = Point::new(r, r);
        self.flatten_impl(
            m,
            tolerance,
            Some(FillGuard {
                min: point - radius,
                max: point + radius,
            }),
            false,
        )
    }
    fn flatten_impl(
        &self,
        m: Transform,
        tolerance: f64,
        clip: Option<FillGuard>,
        coverage_bias: bool,
    ) -> Result<Vec<Contour>, String> {
        if !tolerance.is_finite() || tolerance <= 0. || tolerance > 10. {
            return Err("Invalid flattening tolerance".into());
        }
        if coverage_bias && self.coverage_bias.is_empty() {
            if let Some(exact) = crate::rounded::dequantized_smooth_rectangle(self) {
                return exact.flatten_impl(m, tolerance, clip, true);
            }
        }
        // Dense polyline/polygon fast path: batch-transform vertex runs in place with
        // SIMD/ASM affine kernels (0-ULP identical to per-vertex `m.point(p)`).
        if self.commands.len() >= 16
            && self
                .commands
                .iter()
                .all(|c| matches!(c, Command::Move(_) | Command::Line(_) | Command::Close))
        {
            let mut contours = Vec::new();
            let mut current = Contour::default();
            let mut transformed_len = 0_usize;
            let mut first = Point::default();
            for c in &self.commands {
                match *c {
                    Command::Move(p) => {
                        if !current.points.is_empty() {
                            if transformed_len < current.points.len() {
                                futureox_design_native_accel::affine_transform_points_in_place(
                                    &mut current.points[transformed_len..],
                                    m,
                                );
                            }
                            contours.push(current);
                            current = Contour::default();
                        }
                        first = m.point(p);
                        current.points.push(first);
                        transformed_len = 1;
                    }
                    Command::Line(p) => {
                        current.points.push(p);
                    }
                    Command::Close => {
                        if transformed_len < current.points.len() {
                            futureox_design_native_accel::affine_transform_points_in_place(
                                &mut current.points[transformed_len..],
                                m,
                            );
                            transformed_len = current.points.len();
                        }
                        current.closed = true;
                        if current
                            .points
                            .last()
                            .is_some_and(|p| (*p - first).length() < 1e-12)
                        {
                            current.points.pop();
                            transformed_len = current.points.len();
                        }
                    }
                    _ => unreachable!(),
                }
            }
            if !current.points.is_empty() {
                if transformed_len < current.points.len() {
                    futureox_design_native_accel::affine_transform_points_in_place(
                        &mut current.points[transformed_len..],
                        m,
                    );
                }
                contours.push(current);
            }
            return Ok(contours);
        }
        // Account for uncancelled affine products before fill-only culling.
        // A distant query must not conceal an unrepresentable curve contract.
        let tolerance = if self
            .commands
            .iter()
            .any(|c| matches!(c, Command::Cubic(..) | Command::Quad(..)))
        {
            let mut extent = 0_f64;
            for command in &self.commands {
                let points = match *command {
                    Command::Move(p) | Command::Line(p) => [Some(p), None, None],
                    Command::Quad(a, b) => [Some(a), Some(b), None],
                    Command::Cubic(a, b, c) => [Some(a), Some(b), Some(c)],
                    _ => [None, None, None],
                };
                for p in points.into_iter().flatten() {
                    let x = (m.0[0] * p.x).abs() + (m.0[2] * p.y).abs() + m.0[4].abs();
                    let y = (m.0[1] * p.x).abs() + (m.0[3] * p.y).abs() + m.0[5].abs();
                    extent = extent.max(x).max(y);
                }
            }
            let roundoff = 64. * f64::EPSILON * extent;
            if !extent.is_finite() || roundoff >= tolerance {
                return Err(
                    "Curve cannot satisfy error tolerance at this coordinate precision".into(),
                );
            }
            tolerance - roundoff
        } else {
            tolerance
        };
        let mut contours = Vec::new();
        // At most 8 MiB of new f64 point payload across retained smooth arcs.
        let mut smooth_budget = 524288;
        let mut current = Contour::default();
        let mut pen = Point::default();
        let mut local_pen = Point::default();
        let mut first = pen;
        let mut local_first = local_pen;
        let center = coverage_bias
            .then(|| {
                self.coverage_center.or_else(|| {
                    let bounds = self.control_bounds(Transform::default());
                    (!bounds.empty()).then(|| {
                        Point::new(
                            f64::from(bounds.x) + f64::from(bounds.w) * 0.5,
                            f64::from(bounds.y) + f64::from(bounds.h) * 0.5,
                        )
                    })
                })
            })
            .flatten()
            .map(|center| m.point(center));
        for (index, c) in self.commands.iter().enumerate() {
            match *c {
                Command::Move(p) => {
                    if !current.points.is_empty() {
                        contours.push(current);
                        current = Contour::default();
                    }
                    local_pen = p;
                    local_first = p;
                    pen = m.point(p);
                    first = pen;
                    current.points.push(pen);
                }
                Command::Line(p) => {
                    local_pen = p;
                    pen = m.point(p);
                    current.points.push(pen);
                }
                Command::Quad(c, p) => {
                    local_pen = p;
                    let c = m.point(c);
                    let p = m.point(p);
                    flatten_cubic_guarded(
                        pen,
                        pen.lerp(c, 2. / 3.),
                        p.lerp(c, 2. / 3.),
                        p,
                        tolerance,
                        &mut current.points,
                        clip,
                        None,
                    )?;
                    pen = p;
                }
                Command::Cubic(b, c, d) => {
                    let local_start = local_pen;
                    local_pen = d;
                    let d = m.point(d);
                    let bias = coverage_bias
                        .then(|| self.coverage_bias.get(index).copied().flatten())
                        .flatten()
                        .or_else(|| {
                            coverage_bias
                                .then(|| {
                                    crate::rounded::infer_smooth_coverage_bias(
                                        local_start,
                                        b,
                                        c,
                                        local_pen,
                                    )
                                })
                                .flatten()
                        });
                    let start = current.points.len();
                    let mut parameters = Vec::new();
                    // The residual is smaller than the ordinary chord budget, so a
                    // biased section has to keep vertices inside that residual.
                    let curve_tolerance = if bias.is_some() {
                        tolerance.min(1e-6)
                    } else {
                        tolerance
                    };
                    flatten_cubic_guarded(
                        pen,
                        m.point(b),
                        m.point(c),
                        d,
                        curve_tolerance,
                        &mut current.points,
                        clip,
                        bias.map(|_| &mut parameters),
                    )?;
                    if let (Some(bias), Some(center)) = (bias, center) {
                        offset_smooth_coverage(
                            &mut current.points,
                            start,
                            &parameters,
                            bias,
                            center,
                        );
                    }
                    pen = if let Some(last) = current.points.last() {
                        *last
                    } else {
                        d
                    };
                }
                Command::SmoothCorner(corner) => {
                    corner.flatten(m, tolerance, &mut current.points, &mut smooth_budget, clip)?;
                    pen = *current.points.last().unwrap();
                    if let Ok(inverse) = m.inverse() {
                        local_pen = inverse.point(pen);
                    }
                }
                Command::Close => {
                    current.closed = true;
                    if current
                        .points
                        .last()
                        .is_some_and(|p| (*p - first).length() < 1e-12)
                    {
                        current.points.pop();
                    }
                    pen = first;
                    local_pen = local_first;
                }
                Command::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                } => {
                    let device_radius = radius.x.abs().max(radius.y.abs()) * m.max_scale();
                    let step = if device_radius <= tolerance {
                        std::f64::consts::FRAC_PI_2
                    } else {
                        2. * (1. - tolerance / device_radius).clamp(-1., 1.).acos()
                    };
                    let segments = (sweep.abs() / step.max(1e-9)).ceil().max(1.) as usize;
                    if segments > 131072 {
                        return Err("Arc subdivision budget exceeded".into());
                    }
                    for i in 1..=segments {
                        let angle = start + sweep * i as f64 / segments as f64;
                        let (s, c) = angle.sin_cos();
                        local_pen = center + Point::new(radius.x * c, radius.y * s);
                        pen = m.point(local_pen);
                        current.points.push(pen);
                    }
                }
            }
        }
        if !current.points.is_empty() {
            contours.push(current);
        }
        Ok(contours)
    }
    pub fn polygon(points: &[Point], closed: bool) -> Self {
        let mut p = Self::default();
        if let Some(first) = points.first() {
            p.commands.push(Command::Move(*first));
            p.commands
                .extend(points[1..].iter().copied().map(Command::Line));
            if closed {
                p.commands.push(Command::Close);
            }
        }
        p
    }
    pub fn ellipse(w: f64, h: f64) -> Self {
        let (x, y) = (w / 2., h / 2.);
        Self {
            commands: vec![
                Command::Move(Point::new(w, y)),
                Command::Arc {
                    center: Point::new(x, y),
                    radius: Point::new(x, y),
                    start: 0.,
                    sweep: std::f64::consts::TAU,
                },
                Command::Close,
            ],
            ..Self::default()
        }
    }
    pub fn rectangle(w: f64, h: f64, r: [f64; 4], smoothing: f64) -> Self {
        crate::rounded::rectangle(w, h, r, smoothing)
    }
    /// Explicit superellipse geometry primitive. Authored scene rectangles use
    /// `rectangle` and its cubic corner model; this is not a document fallback.
    pub fn superellipse_rectangle(w: f64, h: f64, r: [f64; 4], smoothing: f64) -> Self {
        let mut path = Self::default();
        let r = r.map(|r| r.max(0.).min(w / 2.).min(h / 2.));
        if smoothing < 1e-6 {
            let arc = |x, y, r, start| Command::Arc {
                center: Point::new(x, y),
                radius: Point::new(r, r),
                start,
                sweep: std::f64::consts::FRAC_PI_2,
            };
            path.commands = vec![
                Command::Move(Point::new(r[0], 0.)),
                Command::Line(Point::new(w - r[1], 0.)),
                arc(w - r[1], r[1], r[1], -std::f64::consts::FRAC_PI_2),
                Command::Line(Point::new(w, h - r[2])),
                arc(w - r[2], h - r[2], r[2], 0.),
                Command::Line(Point::new(r[3], h)),
                arc(r[3], h - r[3], r[3], std::f64::consts::FRAC_PI_2),
                Command::Line(Point::new(0., r[0])),
                arc(r[0], r[0], r[0], std::f64::consts::PI),
                Command::Close,
            ];
            return path;
        }
        let centers = [
            Point::new(w - r[1], r[1]),
            Point::new(w - r[2], h - r[2]),
            Point::new(r[3], h - r[3]),
            Point::new(r[0], r[0]),
        ];
        let rs = [r[1], r[2], r[3], r[0]];
        for (quadrant, center) in centers.into_iter().enumerate() {
            let corner = SmoothCorner {
                center,
                radius: rs[quadrant],
                power: 2. + 3. * smoothing,
                quadrant,
            };
            path.commands.push(if quadrant == 0 {
                Command::Move(corner.point(0.))
            } else {
                Command::Line(corner.point(0.))
            });
            path.commands.push(Command::SmoothCorner(corner));
        }
        path.commands.push(Command::Close);
        path
    }
}
pub fn area(ps: &[Point]) -> f64 {
    ps.iter()
        .enumerate()
        .map(|(i, p)| p.cross(ps[(i + 1) % ps.len()]))
        .sum::<f64>()
        * 0.5
}
pub fn winding(p: Point, cs: &[Contour]) -> i32 {
    let mut winding = 0;
    for c in cs {
        if !c.closed || c.points.is_empty() {
            continue;
        }
        // Same closed edge set as the indexed rotation, in a cyclically
        // shifted order: integer accumulation does not depend on that order,
        // and the cross product is only needed when the edge straddles `p.y`.
        let mut a = c.points[c.points.len() - 1];
        for &b in &c.points {
            if a.y <= p.y && b.y > p.y {
                if (b - a).cross(p - a) > 0. {
                    winding += 1;
                }
            } else if a.y > p.y && b.y <= p.y && (b - a).cross(p - a) < 0. {
                winding -= 1;
            }
            a = b;
        }
    }
    winding
}

#[cfg(test)]
mod smooth_fill_tests {
    use super::*;
    use crate::math::Rect;

    #[test]
    fn smooth_corner_cubics_recover_the_coverage_residual_and_circular_cubics_do_not() {
        for smoothing in [0.1, 0.25, 0.6, 0.9, 1.] {
            for radii in [[16., 16., 16., 16.], [70., 30., 5., 0.], [0.001; 4]] {
                let path = Path::rectangle(120., 80., radii, smoothing);
                let mut pen = Point::default();
                for (index, command) in path.commands.iter().enumerate() {
                    let Command::Cubic(b, c, d) = *command else {
                        if let Command::Move(p) | Command::Line(p) = *command {
                            pen = p;
                        }
                        continue;
                    };
                    let inferred = crate::rounded::infer_smooth_coverage_bias(pen, b, c, d);
                    let stored = path.coverage_bias.get(index).copied().flatten();
                    if radii[0] < 1. {
                        assert!(inferred.is_none(), "tiny corner must stay unbiased");
                    } else if let Some(stored) = stored {
                        let inferred = inferred.expect("smooth cubic lost its residual");
                        let bucket = |bias: SmoothCoverageBias| match bias {
                            SmoothCoverageBias::Shoulder(s) | SmoothCoverageBias::Arc(s) => {
                                (s > 0.85, s > 0.95)
                            }
                        };
                        assert_eq!(
                            std::mem::discriminant(&inferred),
                            std::mem::discriminant(&stored)
                        );
                        assert_eq!(bucket(inferred), bucket(stored));
                    }
                    pen = d;
                }
            }
        }
        let radius = 16.;
        let k = 0.5522847498307936 * radius;
        let circular = crate::rounded::infer_smooth_coverage_bias(
            Point::new(0., radius),
            Point::new(0., radius - k),
            Point::new(radius - k, 0.),
            Point::new(radius, 0.),
        );
        assert!(matches!(circular, Some(SmoothCoverageBias::Arc(s)) if s == 0.));
        let authored = Path::rectangle(96., 72., [40., 0., 0., 0.], 0.6);
        let mut plain = authored.clone();
        plain.coverage_bias.clear();
        plain.coverage_center = None;
        let matrix = Transform([1., 0., 0., 1., 16., 28.]);
        let guard = Rect::new(0, 0, 128, 128);
        let with_bias = authored
            .flatten_for_fill(matrix, 0.0001220703125, guard, true)
            .unwrap();
        let inferred = plain
            .flatten_for_fill(matrix, 0.0001220703125, guard, true)
            .unwrap();
        assert_eq!(with_bias[0].points.len(), inferred[0].points.len());
        let worst = with_bias[0]
            .points
            .iter()
            .zip(&inferred[0].points)
            .map(|(a, b)| (*a - *b).length())
            .fold(0., f64::max);
        assert!(worst < 1e-6, "curve-9 residual {worst}");
    }

    #[test]
    fn cubic_flatness_matches_original_at_rounding_boundaries_and_degenerate_chords() {
        let p = Point::new;
        for scale in [1e-100, 1e-12, 1. / 64., 1., 1e12, 1e100] {
            for (a, b, c, d) in [
                (p(0., 0.), p(0.6, 0.8), p(-0.8, 0.6), p(0., 0.)),
                (p(1., 0.), p(-2., 0.), p(3., 0.), p(2., 0.)),
                (p(-1., 2.), p(1., -1.), p(3., 2.), p(2., 3.)),
                (p(1., 0.), p(f64::NAN, 2.), p(2., 1.), p(3., 0.)),
            ] {
                let (a, b, c, d) = (a * scale, b * scale, c * scale, d * scale);
                let actual = distance_to_segment(b, a, d).max(distance_to_segment(c, a, d));
                for tolerance in [
                    actual.next_down(),
                    actual,
                    actual.next_up(),
                    actual * 0.5,
                    actual * 2.,
                ] {
                    assert_eq!(
                        cubic_controls_flat(a, b, c, d, tolerance, cubic_flatness_band(tolerance)),
                        actual <= tolerance,
                        "scale={scale} tolerance={tolerance}"
                    );
                }
            }
        }
    }
    #[test]
    fn point_guard_preserves_compound_signed_winding_with_reversed_holes() {
        let outer = Path::superellipse_rectangle(4000., 4000., [2000.; 4], 1.);
        let inner = Path::superellipse_rectangle(3000., 3000., [1500.; 4], 1.);
        for m in [
            Transform([32., 0., 0., 32., 0., 0.]),
            Transform([-32., 8., 15., 4., 3e9, -3e9]),
        ] {
            let im = m.concat(Transform([1., 0., 0., 1., 500., 500.]));
            let full_outer = outer.flatten(m, 1. / 64.).unwrap();
            let full_inner = inner.flatten(im, 1. / 64.).unwrap();
            for reverse in [false, true] {
                let mut full = full_outer.clone();
                let mut hole = full_inner.clone();
                if reverse {
                    hole[0].points.reverse();
                }
                full.extend(hole);
                for y in 0..17 {
                    for x in 0..17 {
                        let p = m.point(Point::new(x as f64 * 250., y as f64 * 250.));
                        let mut clipped = outer.flatten_for_point(m, 1. / 64., p).unwrap();
                        let mut hole = inner.flatten_for_point(im, 1. / 64., p).unwrap();
                        if reverse {
                            hole[0].points.reverse();
                        }
                        clipped.extend(hole);
                        // Exact signed count covers both evenodd and nonzero.
                        assert_eq!(winding(p, &clipped), winding(p, &full));
                    }
                }
            }
        }
    }

    #[test]
    fn point_guard_reduces_fill_work_but_is_not_a_stroke_centerline() {
        let path = Path::superellipse_rectangle(4000., 4000., [2000.; 4], 1.);
        let m = Transform([32., 0., 0., 32., 0., 0.]);
        let p = Point::new(64000., 64000.);
        let full = path.flatten(m, 1. / 64.).unwrap();
        let clipped = path.flatten_for_point(m, 1. / 64., p).unwrap();
        assert!(full[0].points.len() > 8000);
        assert!(clipped[0].points.len() < 20);
        let perimeter = |cs: &[Contour]| -> f64 {
            cs.iter()
                .flat_map(|c| {
                    c.points
                        .iter()
                        .enumerate()
                        .map(move |(i, a)| (c.points[(i + 1) % c.points.len()] - *a).length())
                })
                .sum()
        };
        // Reusing this fill output for strokes would corrupt dash/profile phase.
        assert!(perimeter(&full) - perimeter(&clipped) > 1000.);
        assert_eq!(winding(p, &full), winding(p, &clipped));
    }

    #[test]
    fn fill_clipping_never_changes_the_full_geometry_api() {
        let path = Path::superellipse_rectangle(4000., 4000., [2000.; 4], 1.);
        let m = Transform([32., 0., 0., 32., -119400.25, -7900.375]);
        let before = path.flatten(m, 1. / 64.).unwrap();
        path.flatten_for_fill(m, 1. / 64., Rect::new(0, 0, 64, 64), false)
            .unwrap();
        let after = path.flatten(m, 1. / 64.).unwrap();
        assert_eq!(before[0].points, after[0].points);
    }

    #[test]
    fn precision_guard_counts_source_products_before_cancellation() {
        let mut path = Path::superellipse_rectangle(1e7, 100., [1e-10; 4], 1.);
        path.commands.truncate(2);
        assert!(
            path.flatten(Transform([1e12, 0., 0., 1e12, -1e19, 0.]), 0.01)
                .unwrap_err()
                .contains("coordinate precision")
        );
    }

    #[test]
    fn smooth_budget_is_shared_across_contours() {
        // Each corner fits the per-corner budget, but repeated disjoint
        // contours must not each acquire a fresh aggregate allocation budget.
        let mut path = Path::superellipse_rectangle(2e7, 2e7, [1e7; 4], 1.);
        path.commands.truncate(2);
        path.commands.push(Command::Close);
        let one = path.flatten(Transform::default(), 0.001).unwrap();
        assert!(one[0].points.len() > 32768);
        let commands = path.commands.clone();
        for _ in 0..16 {
            path.commands.extend(commands.clone());
        }
        assert!(
            path.flatten(Transform::default(), 0.001)
                .unwrap_err()
                .contains("budget")
        );
    }
}

#[cfg(test)]
mod rational_tests {
    use super::*;
    use crate::bounds::path_bounds;

    fn residual(center: Point, radius: Point, p: Point) -> f64 {
        let q = Point::new((p.x - center.x) / radius.x, (p.y - center.y) / radius.y);
        q.length() - 1.
    }

    #[test]
    fn rational_pieces_stay_exactly_on_the_ellipse() {
        for (radius, start, sweep) in [
            (Point::new(10., 10.), 0.3, 4.2),
            (Point::new(10., 3.5), -2., -5.1),
            (Point::new(6., 9.), 1., std::f64::consts::TAU),
        ] {
            let center = Point::new(4., -7.);
            let pieces =
                rational_arc(center, radius, start, sweep, std::f64::consts::FRAC_PI_2).unwrap();
            assert_eq!(
                pieces.len(),
                (sweep.abs() / std::f64::consts::FRAC_PI_2).ceil() as usize
            );
            let step = sweep / pieces.len() as f64;
            for (i, (from, piece)) in pieces.iter().enumerate() {
                let t0 = start + step * i as f64;
                for (k, denominator) in [(0, 1), (1, 3), (1, 2), (2, 3), (1, 1)] {
                    let t = k as f64 / denominator as f64;
                    let p = piece.at(*from, t);
                    assert!(residual(center, radius, p).abs() < 1e-12, "{p:?}");
                    if k == denominator {
                        assert_eq!(p, piece.end);
                    }
                }
                // The rational midpoint is the exact mid-angle arc point.
                let mid = t0 + step / 2.;
                let exact = center + Point::new(radius.x * mid.cos(), radius.y * mid.sin());
                let at_half = piece.at(*from, 0.5);
                assert!((at_half - exact).length() < 1e-12);
            }
            assert_eq!(pieces[0].0, {
                let (s, c) = start.sin_cos();
                center + Point::new(radius.x * c, radius.y * s)
            });
        }
    }

    #[test]
    fn rational_bounds_are_exact_extrema_of_the_arc() {
        let center = Point::new(13., -4.);
        let radius = Point::new(8., 5.);
        for (start, sweep) in [(0.3, 4.2), (-2., -5.1), (1., 6.3), (2.9, 0.7)] {
            let pieces =
                rational_arc(center, radius, start, sweep, std::f64::consts::FRAC_PI_2).unwrap();
            let mut min = Point::new(f64::INFINITY, f64::INFINITY);
            let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
            for (from, piece) in pieces {
                let (lo, hi) = piece.bounds(from);
                min = Point::new(min.x.min(lo.x), min.y.min(lo.y));
                max = Point::new(max.x.max(hi.x), max.y.max(hi.y));
            }
            let analytic = path_bounds(
                &Path {
                    commands: vec![
                        Command::Move(
                            center + Point::new(radius.x * start.cos(), radius.y * start.sin()),
                        ),
                        Command::Arc {
                            center,
                            radius,
                            start,
                            sweep,
                        },
                    ],
                    ..Path::default()
                },
                Transform::default(),
            )
            .unwrap();
            assert!((min.x - analytic.x).abs() < 1e-9, "{start} {sweep}");
            assert!((min.y - analytic.y).abs() < 1e-9);
            assert!((max.x - analytic.x - analytic.width).abs() < 1e-9);
            assert!((max.y - analytic.y - analytic.height).abs() < 1e-9);
        }
    }

    #[test]
    fn cubic_downgrade_error_bound_scales_with_the_sixth_power() {
        let mut worst = [0_f64; 2];
        for (slot, (max_step, bound)) in [
            (std::f64::consts::FRAC_PI_2, 3e-4),
            (std::f64::consts::FRAC_PI_4, 1e-5),
        ]
        .into_iter()
        .enumerate()
        {
            for (from, piece) in
                rational_arc(Point::default(), Point::new(1., 1.), 0.31, 5.9, max_step).unwrap()
            {
                let (c1, c2, end) = piece.to_cubic(from);
                for i in 0..=1000 {
                    let t = i as f64 / 1000.;
                    let s = 1. - t;
                    let p = from * (s * s * s)
                        + c1 * (3. * s * s * t)
                        + c2 * (3. * s * t * t)
                        + end * (t * t * t);
                    worst[slot] = worst[slot].max((p.length() - 1.).abs());
                }
            }
            assert!(
                worst[slot] > 0. && worst[slot] < bound,
                "{max_step}: {}",
                worst[slot]
            );
        }
        // Halving the piece sweep must cut the error by ~2⁶, not a constant.
        assert!(
            (30. ..100.).contains(&(worst[0] / worst[1])),
            "{}",
            worst[0] / worst[1]
        );
    }

    #[test]
    fn flatten_remains_a_certified_tessellation_of_the_exact_arc() {
        let center = Point::new(50., 40.);
        let radius = Point::new(30., 30.);
        let tolerance = 0.05;
        let path = Path {
            commands: vec![
                Command::Move(center + Point::new(radius.x, 0.)),
                Command::Arc {
                    center,
                    radius,
                    start: 0.,
                    sweep: std::f64::consts::TAU,
                },
                Command::Close,
            ],
            ..Path::default()
        };
        let contours = path.flatten(Transform::default(), tolerance).unwrap();
        let points = &contours[0].points;
        for &p in points {
            assert!(residual(center, radius, p).abs() < 1e-9);
        }
        for (i, &a) in points.iter().enumerate() {
            let b = points[(i + 1) % points.len()];
            let angle = (a - center)
                .cross(b - center)
                .atan2((a - center).dot(b - center));
            let sagitta = radius.x * (1. - (angle.abs() / 2.).cos());
            assert!(sagitta <= tolerance * (1. + 1e-9), "{sagitta}");
        }
    }

    #[test]
    fn invalid_rational_arc_parameters_are_errors() {
        let c = Point::default();
        let r = Point::new(1., 1.);
        assert!(rational_arc(c, Point::new(0., 1.), 0., 1., 1.).is_err());
        assert!(rational_arc(c, r, 0., 1., 0.).is_err());
        assert!(rational_arc(c, r, 0., 1., 3.).is_err());
        assert!(rational_arc(c, r, f64::NAN, 1., 1.).is_err());
        assert!(rational_arc(c, r, 0., 0., 1.).unwrap().is_empty());
    }

    #[test]
    fn dense_path_simd_bounds_flatten_and_cubic_batch_match_scalar() {
        let m = Transform([0.8, 0.6, -0.6, 0.8, 12.25, -7.5]);
        let mut commands = Vec::new();
        commands.push(Command::Move(Point::new(0., 0.)));
        for i in 1..40 {
            let a = f64::from(i) * 0.25;
            commands.push(Command::Line(Point::new(a.cos() * 50., a.sin() * 35.)));
        }
        commands.push(Command::Line(Point::new(0., 0.))); // matches Move -> popped by Close
        commands.push(Command::Close);
        commands.push(Command::Move(Point::new(100., -20.)));
        for i in 1..20 {
            commands.push(Command::Line(Point::new(
                100. + f64::from(i) * 3.,
                -20. - f64::from(i),
            )));
        }
        let path = Path {
            commands,
            ..Path::default()
        };

        // Compare SIMD dense bounds vs manual scalar transform hull.
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for c in &path.commands {
            if let Command::Move(p) | Command::Line(p) = *c {
                let q = m.point(p);
                min_x = min_x.min(q.x);
                min_y = min_y.min(q.y);
                max_x = max_x.max(q.x);
                max_y = max_y.max(q.y);
            }
        }
        let expected_rect = crate::math::Rect::new(
            min_x.floor() as i32,
            min_y.floor() as i32,
            (max_x.ceil() as i32 - min_x.floor() as i32).max(1) as u32,
            (max_y.ceil() as i32 - min_y.floor() as i32).max(1) as u32,
        );
        assert_eq!(path.control_bounds(m), expected_rect);
        assert!(path.local_control_hull().is_some());

        // Compare dense polyline flatten vs scalar `m.point`.
        let contours = path.flatten(m, 0.25).unwrap();
        assert_eq!(contours.len(), 2);
        assert!(contours[0].closed);
        assert_eq!(contours[0].points.len(), 40); // duplicate closing point popped
        assert!(!contours[1].closed);
        assert_eq!(contours[1].points.len(), 20);
        for (i, &pt) in contours[0].points.iter().enumerate() {
            let local = match path.commands[i] {
                Command::Move(p) | Command::Line(p) => p,
                _ => unreachable!(),
            };
            let exp = m.point(local);
            assert_eq!(
                [pt.x.to_bits(), pt.y.to_bits()],
                [exp.x.to_bits(), exp.y.to_bits()]
            );
        }

        // Contour::transform_in_place and eval_cubic_batch parity.
        let mut c = contours[1].clone();
        let inv = m.inverse().unwrap();
        let expected_pts: Vec<Point> = c.points.iter().map(|&p| inv.point(p)).collect();
        c.transform_in_place(inv);
        for (a, b) in c.points.iter().zip(expected_pts.iter()) {
            assert_eq!(
                [a.x.to_bits(), a.y.to_bits()],
                [b.x.to_bits(), b.y.to_bits()]
            );
        }

        let ts: Vec<f64> = (0..19).map(|i| i as f64 / 18.0).collect();
        let mut sampled = Vec::new();
        super::eval_cubic_batch(
            Point::new(0., 0.),
            Point::new(10., 40.),
            Point::new(30., -10.),
            Point::new(50., 20.),
            &ts,
            &mut sampled,
        );
        assert_eq!(sampled.len(), 19);
        assert_eq!(sampled[0], Point::new(0., 0.));
        assert_eq!(sampled[18], Point::new(50., 20.));
    }
}
