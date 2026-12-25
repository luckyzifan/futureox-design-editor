//! Editable vector brushes preserving source Bezier commands. Scatter uses bounded
//! arc-length inversion. Straight Stretch is an exact affine map; curved, corner,
//! cusp and closed Stretch use the same arc-length budget without flattening the source.
mod stretch;
use crate::{
    math::{Point, Transform},
    path::{Command, Path, area, winding},
    scene::Network,
    stroke::WidthPoint,
};
use serde::{Deserialize, Serialize};

const LIMIT: usize = 250_000;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DynamicStroke {
    pub frequency: f64,
    pub wiggle: f64,
    pub smoothen: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<u32>,
}

impl DynamicStroke {
    pub fn validate(&self) -> Result<(), String> {
        if ![self.frequency, self.wiggle, self.smoothen]
            .iter()
            .all(|v| v.is_finite())
            || !(0. ..=100.).contains(&self.frequency)
            || !(0. ..=100.).contains(&self.wiggle)
            || !(0. ..=1.).contains(&self.smoothen)
        {
            return Err("Invalid dynamic stroke parameters".into());
        }
        Ok(())
    }
}

fn one_f64() -> f64 {
    1.0
}

fn is_zero_f64(v: &f64) -> bool {
    *v == 0.0
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VectorBrushLayer {
    pub source: Network,
    pub color: String,
    #[serde(default = "one_f64")]
    pub opacity: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrushTiltSample {
    pub position: f64,
    pub tilt_x: f64,
    pub tilt_y: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VectorBrush {
    pub source: Network,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    pub width: f64,
    pub spacing: f64,
    pub seed: u32,
    pub rotation: f64,
    pub rotation_variance: f64,
    pub scale_variance: f64,
    pub scatter: f64,
    pub follow_tangent: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_bounds: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<VectorBrushLayer>,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub tilt_angle: f64,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub tilt_scale: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tilt_samples: Vec<BrushTiltSample>,
}

impl VectorBrush {
    pub fn has_schema38_features(&self) -> bool {
        self.source_bounds.is_some()
            || !self.layers.is_empty()
            || self.tilt_angle != 0.0
            || self.tilt_scale != 0.0
            || !self.tilt_samples.is_empty()
    }

    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.mode.as_str(), "stretch" | "scatter")
            || self
                .direction
                .as_deref()
                .is_some_and(|d| !matches!(d, "forward" | "backward"))
            || ![
                self.width,
                self.spacing,
                self.rotation,
                self.rotation_variance,
                self.scale_variance,
                self.scatter,
                self.tilt_angle,
                self.tilt_scale,
            ]
            .iter()
            .all(|v| v.is_finite())
            || !(0.001..=10000.).contains(&self.width)
            || !(0.001..=1e7).contains(&self.spacing)
            || self.rotation.abs() > std::f64::consts::TAU
            || !(0. ..=std::f64::consts::TAU).contains(&self.rotation_variance)
            || !(0. ..=0.99).contains(&self.scale_variance)
            || !(0. ..=10000.).contains(&self.scatter)
            || self.tilt_angle.abs() > std::f64::consts::TAU
            || !(-0.95..=2.0).contains(&self.tilt_scale)
            || self.layers.len() > 16
            || self.tilt_samples.len() > 512
        {
            return Err("Invalid vector brush parameters".into());
        }
        if let Some([x0, y0, x1, y1]) = self.source_bounds
            && (![x0, y0, x1, y1]
                .iter()
                .all(|v| v.is_finite() && v.abs() <= 1e7)
                || x1 - x0 <= 1e-6
                || y1 - y0 <= 1e-6)
        {
            return Err("Invalid vector brush sourceBounds".into());
        }
        if self.tilt_samples.iter().any(|s| {
            !s.position.is_finite()
                || !(0.0..=1.0).contains(&s.position)
                || !s.tilt_x.is_finite()
                || !(-90.0..=90.0).contains(&s.tilt_x)
                || !s.tilt_y.is_finite()
                || !(-90.0..=90.0).contains(&s.tilt_y)
        }) || self
            .tilt_samples
            .windows(2)
            .any(|w| w[1].position - w[0].position < 1e-6)
        {
            return Err("Invalid vector brush tilt samples".into());
        }
        for layer in &self.layers {
            if !layer.opacity.is_finite() || !(0.0..=1.0).contains(&layer.opacity) {
                return Err("Invalid vector brush layer opacity".into());
            }
            crate::color::parse(&layer.color, crate::color::ColorSpace::Srgb)
                .map_err(|_| "Invalid vector brush layer color".to_string())?;
            check_network(&layer.source)?;
        }
        check_network(&self.source)
    }
}

pub fn requires_schema38(doc: &crate::scene::Document) -> bool {
    doc.nodes.values().any(|n| {
        n.vector_brush
            .as_ref()
            .is_some_and(|b| b.has_schema38_features())
            || n.instance.as_ref().is_some_and(|inst| {
                inst.overrides.values().any(|ov| {
                    ov.get("vectorBrush").is_some_and(|vb| {
                        vb.get("sourceBounds").is_some_and(|v| !v.is_null())
                            || vb
                                .get("layers")
                                .and_then(|v| v.as_array())
                                .is_some_and(|a| !a.is_empty())
                            || vb
                                .get("tiltSamples")
                                .and_then(|v| v.as_array())
                                .is_some_and(|a| !a.is_empty())
                            || vb
                                .get("tiltAngle")
                                .and_then(|v| v.as_f64())
                                .is_some_and(|v| v != 0.0)
                            || vb
                                .get("tiltScale")
                                .and_then(|v| v.as_f64())
                                .is_some_and(|v| v != 0.0)
                    })
                })
            })
    })
}

fn check_network(n: &Network) -> Result<(), String> {
    if n.vertices.len() > 4096 || n.edges.len() > 4096 {
        return Err("Vector brush input budget exceeded".into());
    }
    let mut vertices = std::collections::HashSet::new();
    let mut edges = std::collections::HashSet::new();
    if !matches!(n.fill_rule.as_str(), "nonzero" | "evenodd")
        || n.vertices
            .iter()
            .any(|v| v.id.is_empty() || v.id.len() > 128 || !vertices.insert(v.id.as_str()))
        || n.edges.iter().any(|e| {
            e.id.is_empty()
                || e.id.len() > 128
                || !edges.insert(e.id.as_str())
                || !vertices.contains(e.from.as_str())
                || !vertices.contains(e.to.as_str())
        })
    {
        return Err("Invalid vector brush network identifiers".into());
    }
    if n.filled_faces.as_ref().is_some_and(|faces| {
        faces.len() > 4096
            || faces
                .iter()
                .any(|face| face.len() > 4096 || face.iter().any(|id| !edges.contains(id.as_str())))
    }) {
        return Err("Invalid vector brush source fill faces".into());
    }
    if n.vertices
        .iter()
        .any(|p| !p.x.is_finite() || !p.y.is_finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7)
        || n.edges
            .iter()
            .flat_map(|e| [e.c1, e.c2])
            .flatten()
            .any(|p| !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7)
    {
        return Err("Invalid vector brush coordinates".into());
    }
    Ok(())
}

// A certified geometric bracket: chord <= cubic arc length <= control polygon.
// Sum of bracket widths is bounded, rather than treating flatness as length error.
pub const ARC_ERROR: f64 = 0.00001;
const WORK_LIMIT: usize = 8_000_000;

#[derive(Clone, Copy)]
struct Curve([Point; 4]);

// Inverting many samples along the same guide repeatedly visits the same
// dyadic subcurves. Compare all control-point bits, including signed zero.
#[derive(Clone, Copy)]
struct ArcBracket {
    points: [[u64; 2]; 4],
    bounds: (f64, f64),
    work: usize,
}

thread_local! {
    static ARC_BRACKETS: Vec<std::cell::Cell<Option<ArcBracket>>> =
        vec![std::cell::Cell::new(None); 512];
}

#[cfg(any(target_arch = "wasm32", test))]
// WebAssembly emulates correctly rounded hypot in software. For ordinary
// guide coordinates, certify a hardware sqrt against both rounding midpoints.
// Keep the library implementation for extreme exponents and ambiguous ties.
#[inline]
fn guide_hypot(dx: f64, dy: f64) -> f64 {
    let x = dx.abs();
    let y = dy.abs();
    if !(x >= 1e-60 && x <= 1e60 && y >= 1e-60 && y <= 1e60) {
        return dx.hypot(dy);
    }
    // Dekker split. Products and residuals stay in the normal binary64 range.
    #[inline]
    fn square_error(a: f64, square: f64) -> f64 {
        let split = 134_217_729. * a;
        let hi = split - (split - a);
        let lo = a - hi;
        ((hi * hi - square) + (hi + hi) * lo) + lo * lo
    }
    let (x, y) = if x < y { (y, x) } else { (x, y) };
    let xx = x * x;
    let yy = y * y;
    let sum = xx + yy;
    let h = sum.sqrt();
    let hh = h * h;
    // FastTwoSum recovers the addition residual. The leading subtraction
    // sum - hh is exact (Sterbenz). All remaining terms are O(epsilon * sum).
    let low = (yy - (sum - xx)) + square_error(x, xx) + square_error(y, yy);
    let residual = (sum - hh) + (low - square_error(h, hh));
    // In squared coordinates the distances to the two midpoints are
    // h * gap +/- gap²/4. The conservative margin covers the gap² term and
    // residual summation error (< 32 epsilon² * sum) even at powers of two.
    let slack = 64. * f64::EPSILON * f64::EPSILON * sum;
    if residual > -h * (h - h.next_down()) + slack && residual < h * (h.next_up() - h) - slack {
        h
    } else {
        dx.hypot(dy)
    }
}

#[inline]
fn distance(a: Point, b: Point) -> f64 {
    vector_length(b - a)
}

#[inline]
fn vector_length(v: Point) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        guide_hypot(v.x, v.y)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        v.length()
    }
}

impl Curve {
    fn split(self) -> (Self, Self) {
        let p = self.0;
        let a = (p[0] + p[1]) * 0.5;
        let b = (p[1] + p[2]) * 0.5;
        let c = (p[2] + p[3]) * 0.5;
        let d = (a + b) * 0.5;
        let e = (b + c) * 0.5;
        let f = (d + e) * 0.5;
        (Self([p[0], a, d, f]), Self([f, e, c, p[3]]))
    }
    fn bounds(self, tol: f64, depth: u32, work: &mut usize) -> Result<(f64, f64), String> {
        if depth != 0 || tol != ARC_ERROR / 64. {
            return self.measure_bounds(tol, depth, work);
        }
        let points = self.0.map(|p| [p.x.to_bits(), p.y.to_bits()]);
        let hash = points.iter().flatten().fold(0_u64, |h, bits| {
            (h.rotate_left(13) ^ bits).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        });
        ARC_BRACKETS.with(|slots| {
            let slot = &slots[hash as usize % slots.len()];
            if let Some(hit) = slot.get()
                && hit.points == points
            {
                // Charge the same subdivisions as a cold traversal. Stop on the
                // first over-budget unit, just like the recursive implementation.
                if hit.work > WORK_LIMIT.saturating_sub(*work) {
                    *work = WORK_LIMIT + 1;
                    return Err("Vector brush arc-length work budget exceeded".into());
                }
                *work += hit.work;
                return Ok(hit.bounds);
            }
            let before = *work;
            let bounds = self.measure_bounds(tol, depth, work)?;
            slot.set(Some(ArcBracket {
                points,
                bounds,
                work: *work - before,
            }));
            Ok(bounds)
        })
    }
    fn measure_bounds(self, tol: f64, depth: u32, work: &mut usize) -> Result<(f64, f64), String> {
        *work += 1;
        if *work > WORK_LIMIT {
            return Err("Vector brush arc-length work budget exceeded".into());
        }
        let p = self.0;
        let lo = distance(p[0], p[3]);
        let hi = distance(p[0], p[1]) + distance(p[1], p[2]) + distance(p[2], p[3]);
        if hi - lo <= tol {
            return Ok((lo, hi));
        }
        if depth >= 32 {
            return Err("Vector brush arc-length precision budget exceeded".into());
        }
        let (a, b) = self.split();
        let (a0, a1) = a.measure_bounds(tol / 2., depth + 1, work)?;
        let (b0, b1) = b.measure_bounds(tol / 2., depth + 1, work)?;
        Ok((a0 + b0, a1 + b1))
    }
    /// Subdivide a cubic into bounded guide segments while certifying each
    /// segment's exact arc-length bracket `(lo, hi)` within `length_tol`.
    /// Capping per-edge leaf depth prevents 100k+ microscopic quadrature leaves
    /// on long multi-edge guides while keeping the summed bracket width `<= ARC_ERROR`.
    fn track_segments(
        self,
        length_tol: f64,
        max_depth: u32,
        depth: u32,
        out: &mut Vec<Segment>,
        work: &mut usize,
    ) -> Result<(), String> {
        *work += 1;
        if *work > WORK_LIMIT || out.len() >= 100_000 {
            return Err("Vector brush arc-length work budget exceeded".into());
        }
        let p = self.0;
        let lo = distance(p[0], p[3]);
        let hi = distance(p[0], p[1]) + distance(p[1], p[2]) + distance(p[2], p[3]);
        if hi - lo <= length_tol {
            out.push(Segment::Cubic(self, lo, hi));
            return Ok(());
        }
        if depth >= max_depth {
            let (l, h) = self.measure_bounds(length_tol, depth, work)?;
            out.push(Segment::Cubic(self, l, h));
            return Ok(());
        }
        if depth >= 32 {
            return Err("Vector brush arc-length precision budget exceeded".into());
        }
        let (a, b) = self.split();
        a.track_segments(length_tol / 2., max_depth, depth + 1, out, work)?;
        b.track_segments(length_tol / 2., max_depth, depth + 1, out, work)
    }
    fn frame(self, u: f64) -> (Point, Point) {
        let p = self.0;
        let v = 1. - u;
        let at = p[0] * (v * v * v)
            + p[1] * (3. * v * v * u)
            + p[2] * (3. * v * u * u)
            + p[3] * (u * u * u);
        let mut t = (p[1] - p[0]) * (3. * v * v)
            + (p[2] - p[1]) * (6. * v * u)
            + (p[3] - p[2]) * (3. * u * u);
        if t.length() < 1e-12 {
            t = if u < 0.5 { p[2] - p[0] } else { p[3] - p[1] };
            if t.length() < 1e-12 {
                t = p[3] - p[0];
            }
        }
        let len = t.length();
        (
            at,
            if len > 0. {
                t * (1. / len)
            } else {
                Point::new(1., 0.)
            },
        )
    }
    fn at_distance(self, mut d: f64, work: &mut usize) -> Result<(Point, Point), String> {
        let original = self;
        let mut c = self;
        let (mut start, mut end) = (0., 1.);
        for _ in 0..48 {
            let (lo, hi) = c.bounds(ARC_ERROR / 128., 0, work)?;
            if hi <= ARC_ERROR {
                return Ok(original.frame((start + end) / 2.));
            }
            if d <= 0. {
                return Ok(original.frame(start));
            }
            if d >= hi {
                return Ok(original.frame(end));
            }
            let (a, b) = c.split();
            let (l, h) = a.bounds(ARC_ERROR / 128., 0, work)?;
            let mid = (start + end) / 2.;
            if d < l {
                c = a;
                end = mid;
            } else if d > h {
                c = b;
                start = mid;
                d -= (l + h) / 2.;
            } else {
                return Ok(original.frame(mid));
            }
            let _ = lo;
        }
        Err("Vector brush inverse arc-length precision budget exceeded".into())
    }
}

#[derive(Clone, Copy)]
enum Segment {
    Line(Point, Point),
    Cubic(Curve, f64, f64),
}

struct Track {
    segments: Vec<Segment>,
    ends: Vec<f64>,
    length: f64,
    lower: f64,
    upper: f64,
    closed: bool,
}

impl Track {
    fn new(path: &Path, error: f64, work: &mut usize) -> Result<Self, String> {
        let mut segments = Vec::new();
        let (mut pen, mut first) = (Point::new(0., 0.), Point::new(0., 0.));
        let mut moves = 0;
        let mut closed = false;
        for c in &path.commands {
            match *c {
                Command::Move(p) => {
                    moves += 1;
                    pen = p;
                    first = p;
                }
                Command::Line(p) => {
                    if distance(pen, p) > 1e-12 {
                        segments.push(Segment::Line(pen, p));
                    }
                    pen = p;
                }
                Command::Quad(ctrl, p) => {
                    let a = pen.lerp(ctrl, 2. / 3.);
                    let b = p.lerp(ctrl, 2. / 3.);
                    if distance(pen, a) + distance(a, b) + distance(b, p) > 1e-12 {
                        segments.push(Segment::Cubic(Curve([pen, a, b, p]), 0., 0.));
                    }
                    pen = p;
                }
                Command::Cubic(a, b, p) => {
                    if distance(pen, a) + distance(a, b) + distance(b, p) > 1e-12 {
                        segments.push(Segment::Cubic(Curve([pen, a, b, p]), 0., 0.));
                    }
                    pen = p;
                }
                Command::Close => {
                    closed = true;
                    if distance(pen, first) > 1e-12 {
                        segments.push(Segment::Line(pen, first));
                    }
                    pen = first;
                }
                Command::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                } => {
                    let mut arc_path = Path::default();
                    arc_path.commands.push(Command::Move(pen));
                    arc_path.commands.push(Command::Arc {
                        center,
                        radius,
                        start,
                        sweep,
                    });
                    let flat = arc_path.flatten(Transform::default(), error.max(1e-4))?;
                    if let Some(contour) = flat.first() {
                        for pair in contour.points.windows(2) {
                            if distance(pair[0], pair[1]) > 1e-12 {
                                segments.push(Segment::Line(pair[0], pair[1]));
                            }
                        }
                    }
                    let end_angle = start + sweep;
                    pen =
                        center + Point::new(radius.x * end_angle.cos(), radius.y * end_angle.sin());
                }
                Command::SmoothCorner(_) => {
                    return Err("Unsupported vector brush guide command".into());
                }
            }
        }
        if moves != 1 || segments.is_empty() {
            return Err("Vector brush requires one nondegenerate connected guide contour".into());
        }
        let tol = error / segments.len() as f64;
        // Budget at most ~16k structural guide segments across the whole contour
        // so long multi-edge paths never exceed the 100k segment ceiling while
        // short/medium paths keep exact tight quadrature leaves.
        let max_leaves_per_seg = (16_384 / segments.len().max(1)).clamp(8, 1024);
        let max_depth = max_leaves_per_seg.ilog2();
        let mut refined = Vec::new();
        for s in segments {
            match s {
                Segment::Cubic(c, _, _) => {
                    c.track_segments(tol, max_depth, 0, &mut refined, work)?
                }
                s => refined.push(s),
            }
        }
        let segments = refined;
        let mut ends = vec![0.];
        let mut length = 0.;
        let mut lower = 0.;
        let mut upper = 0.;
        for s in &segments {
            let (l, h) = match *s {
                Segment::Line(a, b) => {
                    let d = distance(a, b);
                    (d, d)
                }
                Segment::Cubic(_, l, h) => (l, h),
            };
            lower += l;
            upper += h;
            length += (l + h) / 2.;
            ends.push(length);
        }
        if length <= 1e-9 || !length.is_finite() {
            return Err("Vector brush guide is degenerate".into());
        }
        Ok(Self {
            segments,
            ends,
            length,
            lower,
            upper,
            closed,
        })
    }
    fn frame(&self, d: f64, work: &mut usize) -> Result<(Point, Point), String> {
        let d = d.clamp(0., self.length);
        let i = self
            .ends
            .partition_point(|e| *e <= d)
            .saturating_sub(1)
            .min(self.segments.len() - 1);
        let delta = d - self.ends[i];
        match self.segments[i] {
            Segment::Line(a, b) => {
                let len = distance(a, b);
                let t = (b - a) * (1. / len);
                Ok((a + t * delta, t))
            }
            Segment::Cubic(c, _, _) => c.at_distance(delta, work),
        }
    }
}

fn transformed(path: &Path, m: Transform, out: &mut Vec<Command>) -> Result<(), String> {
    if out.len() + path.commands.len() > LIMIT {
        return Err("Vector brush output budget exceeded".into());
    }
    for c in &path.commands {
        out.push(match *c {
            Command::Move(p) => Command::Move(m.point(p)),
            Command::Line(p) => Command::Line(m.point(p)),
            Command::Cubic(a, b, p) => Command::Cubic(m.point(a), m.point(b), m.point(p)),
            Command::Quad(a, p) => Command::Quad(m.point(a), m.point(p)),
            Command::Close => Command::Close,
            _ => return Err("Unsupported brush source command".into()),
        });
    }
    Ok(())
}

fn random(seed: &mut u32) -> f64 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    f64::from(*seed) / 4294967296. * 2. - 1.
}

fn split_subpaths(path: &Path) -> Vec<Path> {
    let mut subpaths = Vec::new();
    let mut current = Vec::new();
    for cmd in &path.commands {
        if matches!(cmd, Command::Move(_)) && !current.is_empty() {
            subpaths.push(Path {
                commands: std::mem::take(&mut current),
                ..Path::default()
            });
        }
        current.push(cmd.clone());
    }
    if !current.is_empty() {
        subpaths.push(Path {
            commands: current,
            ..Path::default()
        });
    }
    subpaths
}

fn reverse_closed_subpath(subpath: &Path) -> Result<Path, String> {
    #[derive(Clone, Copy)]
    enum Seg {
        Line(Point, Point),
        Quad(Point, Point, Point),
        Cubic(Point, Point, Point, Point),
    }
    let mut segs = Vec::new();
    let mut first = None;
    let mut pen = Point::default();
    for cmd in &subpath.commands {
        match *cmd {
            Command::Move(p) => {
                first = Some(p);
                pen = p;
            }
            Command::Line(p) => {
                segs.push(Seg::Line(pen, p));
                pen = p;
            }
            Command::Quad(c, p) => {
                segs.push(Seg::Quad(pen, c, p));
                pen = p;
            }
            Command::Cubic(a, b, p) => {
                segs.push(Seg::Cubic(pen, a, b, p));
                pen = p;
            }
            Command::Close => {
                if let Some(start) = first
                    && distance(pen, start) > 1e-12
                {
                    segs.push(Seg::Line(pen, start));
                    pen = start;
                }
            }
            _ => return Err("Unsupported brush source command".into()),
        }
    }
    let Some(start) = segs
        .last()
        .map(|s| match *s {
            Seg::Line(_, b) | Seg::Quad(_, _, b) | Seg::Cubic(_, _, _, b) => b,
        })
        .or(first)
    else {
        return Ok(subpath.clone());
    };
    let mut commands = Vec::with_capacity(segs.len() + 2);
    commands.push(Command::Move(start));
    for seg in segs.into_iter().rev() {
        match seg {
            Seg::Line(a, _) => commands.push(Command::Line(a)),
            Seg::Quad(a, c, _) => commands.push(Command::Quad(c, a)),
            Seg::Cubic(a, c1, c2, _) => commands.push(Command::Cubic(c2, c1, a)),
        }
    }
    commands.push(Command::Close);
    Ok(Path {
        commands,
        ..Path::default()
    })
}

/// Convert an `evenodd` multi-contour brush source into `nonzero`-compatible
/// oriented subpaths (outer rings positive winding, holes negative winding)
/// without flattening source Beziers.
fn normalize_source_fill_rule(source: &Path, fill_rule: &str) -> Result<Path, String> {
    if fill_rule != "evenodd" {
        return Ok(source.clone());
    }
    let subs = split_subpaths(source);
    if subs.len() <= 1 {
        return Ok(source.clone());
    }
    let mut flats = Vec::with_capacity(subs.len());
    let mut areas = Vec::with_capacity(subs.len());
    for sub in &subs {
        let flat = sub.flatten(Transform::default(), 0.02)?;
        let signed: f64 = flat.iter().map(|c| area(&c.points)).sum();
        flats.push(flat);
        areas.push(signed);
    }
    let mut commands = Vec::with_capacity(source.commands.len() + subs.len());
    for (i, sub) in subs.iter().enumerate() {
        let probe = flats[i]
            .first()
            .and_then(|c| c.points.first().copied())
            .unwrap_or_default();
        let mut depth = 0usize;
        for (j, other) in flats.iter().enumerate() {
            if i != j && winding(probe, other).abs() % 2 == 1 {
                depth += 1;
            }
        }
        let want_positive = depth % 2 == 0;
        let is_positive = areas[i] >= 0.;
        if want_positive == is_positive {
            commands.extend(sub.commands.iter().cloned());
        } else {
            commands.extend(reverse_closed_subpath(sub)?.commands);
        }
    }
    Ok(Path {
        commands,
        ..Path::default()
    })
}

fn profile_widths(ps: &[WidthPoint], t: f64, closed: bool) -> (f64, f64) {
    if ps.is_empty() {
        return (1., 1.);
    }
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

fn validate_profile_for_brush(ps: &[WidthPoint], closed: bool) -> Result<(), String> {
    if ps.is_empty() {
        return Ok(());
    }
    crate::stroke::validate_width_profile(ps)?;
    if closed {
        crate::stroke::validate_seam(ps)?;
    }
    Ok(())
}

/// Deterministically perturb and smooth a stroke/brush guide path per Figma's
/// Dynamic Stroke (`frequency`, `wiggle`, `smoothen`).
pub fn apply_dynamic_stroke(
    path: &Path,
    dynamic: &DynamicStroke,
    base_width: f64,
) -> Result<Path, String> {
    dynamic.validate()?;
    if path.commands.is_empty() || dynamic.frequency <= 1e-9 || dynamic.wiggle <= 1e-9 {
        return Ok(path.clone());
    }
    let bw = if base_width.is_finite() && base_width > 0. {
        base_width.clamp(0.5, 10000.)
    } else {
        4.
    };
    let freq = dynamic.frequency.clamp(0., 100.);
    let min_step = (bw * 0.45).max(1.25);
    let max_step = (bw * 16.0).clamp(16.0, 200.0);
    let step = (max_step * (min_step / max_step).powf((freq / 100.0).powf(0.65)))
        .clamp(min_step, 200.0);
    let max_amp = ((bw * 2.5).max(2.0)).min(step * 0.45);
    let amp = (dynamic.wiggle.clamp(0., 100.) / 100.0) * max_amp;
    let mut work = 0usize;
    let mut out = Vec::new();
    let base_seed = dynamic.seed.unwrap_or(0x9E37_79B9);
    for (contour_idx, sub) in split_subpaths(path).into_iter().enumerate() {
        let Ok(track) = Track::new(&sub, 1e-4, &mut work) else {
            if out.len() + sub.commands.len() > LIMIT {
                return Err("Dynamic stroke output budget exceeded".into());
            }
            out.extend(sub.commands);
            continue;
        };
        let n = (track.length / step).ceil().clamp(2., 2048.) as usize;
        let count = if track.closed { n } else { n + 1 };
        let mut seed = base_seed.wrapping_add((contour_idx as u32).wrapping_mul(0x85EB_CA6B));
        let mut pts = Vec::with_capacity(count);
        for i in 0..count {
            let s = track.length * (i as f64 / n as f64);
            let (p, tangent) = track.frame(s, &mut work)?;
            if !track.closed && (i == 0 || i == n) {
                pts.push(p);
                continue;
            }
            let normal = Point::new(-tangent.y, tangent.x);
            let dn = random(&mut seed) * amp;
            let dt = random(&mut seed) * (amp * 0.15).min(step * 0.25);
            pts.push(p + normal * dn + tangent * dt);
        }
        let blend = dynamic.smoothen * 0.35;
        if blend > 1e-6 && pts.len() >= 3 {
            let prev = pts.clone();
            for i in 0..pts.len() {
                if !track.closed && (i == 0 || i == pts.len() - 1) {
                    continue;
                }
                let left = if i == 0 {
                    prev[prev.len() - 1]
                } else {
                    prev[i - 1]
                };
                let right = if i + 1 == prev.len() {
                    prev[0]
                } else {
                    prev[i + 1]
                };
                let mid = (left + right) * 0.5;
                pts[i] = prev[i].lerp(mid, blend);
            }
        }
        if out.len() + count + 4 > LIMIT {
            return Err("Dynamic stroke output budget exceeded".into());
        }
        out.push(Command::Move(pts[0]));
        if dynamic.smoothen <= 1e-6 {
            for &p in &pts[1..] {
                out.push(Command::Line(p));
            }
            if track.closed {
                out.push(Command::Close);
            }
        } else {
            let smooth = dynamic.smoothen.clamp(0., 1.);
            let seg_count = if track.closed {
                pts.len()
            } else {
                pts.len() - 1
            };
            let get = |idx: isize| -> Point {
                if track.closed {
                    pts[idx.rem_euclid(pts.len() as isize) as usize]
                } else if idx < 0 {
                    pts[0] * 2. - pts[1]
                } else if idx >= pts.len() as isize {
                    let last = pts.len() - 1;
                    pts[last] * 2. - pts[last - 1]
                } else {
                    pts[idx as usize]
                }
            };
            for i in 0..seg_count {
                let p0 = get(i as isize - 1);
                let p1 = get(i as isize);
                let p2 = get(i as isize + 1);
                let p3 = get(i as isize + 2);
                let lin_c1 = p1 + (p2 - p1) * (1. / 3.);
                let lin_c2 = p2 - (p2 - p1) * (1. / 3.);
                let cat_c1 = p1 + (p2 - p0) * (1. / 6.);
                let cat_c2 = p2 - (p3 - p1) * (1. / 6.);
                let c1 = lin_c1.lerp(cat_c1, smooth);
                let c2 = lin_c2.lerp(cat_c2, smooth);
                out.push(Command::Cubic(c1, c2, p2));
            }
            if track.closed {
                out.push(Command::Close);
            }
        }
    }
    Ok(Path {
        commands: out,
        ..Path::default()
    })
}

fn sample_tilt(samples: &[BrushTiltSample], t: f64) -> (f64, f64) {
    if samples.is_empty() {
        return (0.0, 0.0);
    }
    let t = t.clamp(0.0, 1.0);
    let idx = samples.partition_point(|s| s.position <= t);
    if idx == 0 {
        return (samples[0].tilt_x, samples[0].tilt_y);
    }
    if idx >= samples.len() {
        let last = samples[samples.len() - 1];
        return (last.tilt_x, last.tilt_y);
    }
    let a = samples[idx - 1];
    let b = samples[idx];
    let span = b.position - a.position;
    let f = if span <= 1e-12 {
        0.0
    } else {
        ((t - a.position) / span).clamp(0.0, 1.0)
    };
    (
        a.tilt_x + (b.tilt_x - a.tilt_x) * f,
        a.tilt_y + (b.tilt_y - a.tilt_y) * f,
    )
}

fn tilt_factors(brush: &VectorBrush, t: f64) -> (f64, f64) {
    if brush.tilt_samples.is_empty() || (brush.tilt_angle == 0.0 && brush.tilt_scale == 0.0) {
        return (0.0, 1.0);
    }
    let (tx, ty) = sample_tilt(&brush.tilt_samples, t);
    let mag = ((tx / 90.0).hypot(ty / 90.0)).clamp(0.0, 1.0);
    let signed = ((tx + 0.5 * ty) / 90.0).clamp(-1.0, 1.0);
    let rot = brush.tilt_angle * signed;
    let scale = (1.0 + brush.tilt_scale * mag).clamp(0.05, 4.0);
    (rot, scale)
}

fn build_tilt_effective_profile(
    base_profile: &[WidthPoint],
    brush: &VectorBrush,
    closed: bool,
) -> Vec<WidthPoint> {
    if brush.tilt_samples.is_empty() || brush.tilt_scale.abs() <= 1e-9 {
        return base_profile.to_vec();
    }
    let mut positions: Vec<f64> =
        Vec::with_capacity(33 + base_profile.len() + brush.tilt_samples.len());
    for i in 0..=16 {
        positions.push(i as f64 / 16.0);
    }
    for p in base_profile {
        positions.push(p.position.clamp(0.0, 1.0));
    }
    for s in &brush.tilt_samples {
        positions.push(s.position.clamp(0.0, 1.0));
    }
    positions.sort_by(f64::total_cmp);
    let mut deduped: Vec<f64> = Vec::with_capacity(positions.len());
    for pos in positions {
        if deduped.last().is_none_or(|prev| pos - *prev >= 1e-4) {
            deduped.push(pos);
        }
    }
    if let Some(last) = deduped.last_mut()
        && (1.0 - *last).abs() < 1e-4
    {
        *last = 1.0;
    }
    let mut out: Vec<WidthPoint> = deduped
        .into_iter()
        .map(|pos| {
            let (l, r) = profile_widths(base_profile, pos, closed);
            let (_, tw) = tilt_factors(brush, pos);
            WidthPoint {
                position: pos,
                left: (l * tw).clamp(0.05, 4.0),
                right: (r * tw).clamp(0.05, 4.0),
            }
        })
        .collect();
    if closed && out.len() >= 2 {
        let first = out[0];
        let last_idx = out.len() - 1;
        if first.position == 0.0 && out[last_idx].position == 1.0 {
            let avg_l = (first.left + out[last_idx].left) * 0.5;
            let avg_r = (first.right + out[last_idx].right) * 0.5;
            out[0].left = avg_l;
            out[0].right = avg_r;
            out[last_idx].left = avg_l;
            out[last_idx].right = avg_r;
        }
    }
    out
}

fn oriented_closed_source(source_net: &Network) -> Result<(Path, [f64; 4]), String> {
    if source_net.edges.is_empty() {
        return Err("Vector brush source must contain closed filled contours".into());
    }
    let mut degrees = std::collections::HashMap::new();
    for e in &source_net.edges {
        *degrees.entry(&e.from).or_insert(0usize) += 1;
        *degrees.entry(&e.to).or_insert(0usize) += 1;
    }
    if degrees.values().any(|&d| d < 2 || d % 2 != 0) {
        return Err("Vector brush source must consist of closed contours".into());
    }
    let raw_source = source_net.paths()?.0;
    let moves = raw_source
        .commands
        .iter()
        .filter(|c| matches!(c, Command::Move(_)))
        .count();
    let closes = raw_source
        .commands
        .iter()
        .filter(|c| matches!(c, Command::Close))
        .count();
    if raw_source.commands.is_empty() || moves == 0 || moves != closes {
        return Err("Vector brush source must contain closed filled contours".into());
    }
    let oriented_source = normalize_source_fill_rule(&raw_source, &source_net.fill_rule)?;
    let mut points = Vec::new();
    for c in &oriented_source.commands {
        match *c {
            Command::Move(p) | Command::Line(p) => points.push(p),
            Command::Cubic(a, b, p) => points.extend([a, b, p]),
            Command::Quad(a, p) => points.extend([a, p]),
            _ => {}
        }
    }
    let xmin = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
    let xmax = points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
    let ymin = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
    let ymax = points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
    if xmax - xmin <= 1e-9 || ymax - ymin <= 1e-9 {
        return Err("Vector brush source has zero extent".into());
    }
    Ok((oriented_source, [xmin, ymin, xmax, ymax]))
}

fn compute_shared_layer_bounds(brush: &VectorBrush) -> Result<[f64; 4], String> {
    if let Some(bounds) = brush.source_bounds {
        return Ok(bounds);
    }
    let mut ux0 = f64::INFINITY;
    let mut uy0 = f64::INFINITY;
    let mut ux1 = f64::NEG_INFINITY;
    let mut uy1 = f64::NEG_INFINITY;
    for layer in &brush.layers {
        let (_, [x0, y0, x1, y1]) = oriented_closed_source(&layer.source)?;
        ux0 = ux0.min(x0);
        uy0 = uy0.min(y0);
        ux1 = ux1.max(x1);
        uy1 = uy1.max(y1);
    }
    if ux1 - ux0 <= 1e-9 || uy1 - uy0 <= 1e-9 {
        return Err("Vector brush layers have zero union extent".into());
    }
    Ok([ux0, uy0, ux1, uy1])
}

pub fn paths(guide: &Network, brush: &VectorBrush) -> Result<Path, String> {
    node_paths(guide, brush, &[], None, brush.width)
}

fn single_source_paths(
    subpaths: &[Path],
    source_net: &Network,
    explicit_bounds: Option<[f64; 4]>,
    brush: &VectorBrush,
    width_profile: &[WidthPoint],
) -> Result<Vec<Command>, String> {
    let (oriented_source, tight) = oriented_closed_source(source_net)?;
    let [xmin, ymin, xmax, ymax] = explicit_bounds.unwrap_or(tight);
    if xmax - xmin <= 1e-9 || ymax - ymin <= 1e-9 {
        return Err("Vector brush source has zero extent".into());
    }
    let source = if brush.direction.as_deref() == Some("backward") {
        let mut rev = Vec::with_capacity(oriented_source.commands.len());
        transformed(
            &oriented_source,
            Transform([-1., 0., 0., -1., xmin + xmax, ymin + ymax]),
            &mut rev,
        )?;
        Path {
            commands: rev,
            ..Path::default()
        }
    } else {
        oriented_source
    };

    let mut work = 0usize;
    let yc = (ymin + ymax) / 2.;
    let mut out = Vec::new();
    let mut seed = brush.seed;
    let mut saw_track = false;

    for sub in subpaths {
        if sub
            .commands
            .iter()
            .any(|c| matches!(c, Command::SmoothCorner(_)))
        {
            return Err("Unsupported vector brush guide command".into());
        }
        let mut track = match Track::new(sub, ARC_ERROR, &mut work) {
            Ok(track) => track,
            Err(err) if subpaths.len() > 1 && err.contains("nondegenerate") => continue,
            Err(err) if subpaths.len() > 1 && err.contains("degenerate") => continue,
            Err(err) => return Err(err),
        };
        validate_profile_for_brush(width_profile, track.closed)?;
        let effective_profile = build_tilt_effective_profile(width_profile, brush, track.closed);
        saw_track = true;
        if brush.mode == "stretch" {
            let (first, t) = track.frame(0., &mut work)?;
            // Straight forward-only polylines without a width/tilt profile stay an exact affine image of the source.
            let straight = effective_profile.is_empty()
                && track.segments.iter().all(|segment| {
                    let Segment::Line(a, b) = *segment else {
                        return false;
                    };
                    let u = (b - a) * (1. / distance(a, b));
                    distance(u, t) <= 1e-12
                });
            if straight {
                let sx = track.length / (xmax - xmin);
                let sy = brush.width / (ymax - ymin);
                transformed(
                    &source,
                    Transform([
                        t.x * sx,
                        t.y * sx,
                        -t.y * sy,
                        t.x * sy,
                        first.x - t.x * sx * xmin + t.y * sy * yc,
                        first.y - t.y * sx * xmin - t.x * sy * yc,
                    ]),
                    &mut out,
                )?;
            } else {
                let stretched = stretch::apply(
                    &track,
                    &source,
                    xmin,
                    xmax,
                    ymin,
                    ymax,
                    brush.width,
                    &effective_profile,
                    &mut work,
                )?;
                if out.len() + stretched.len() > LIMIT {
                    return Err("Vector brush output budget exceeded".into());
                }
                out.extend(stretched);
            }
        } else {
            let count = if track.closed {
                let mut error = ARC_ERROR;
                while (track.lower / brush.spacing).ceil() != (track.upper / brush.spacing).ceil() {
                    error /= 16.;
                    if error < 1e-12 {
                        return Err(
                            "Closed Scatter seam count is ambiguous at the precision budget; change spacing"
                                .into(),
                        );
                    }
                    track = Track::new(sub, error, &mut work).map_err(|_| {
                        "Closed Scatter seam count is ambiguous at the precision/work budget; change spacing"
                    })?;
                }
                (track.lower / brush.spacing).ceil()
            } else {
                (track.length / brush.spacing).floor() + 1.
            };
            if count > 4096. || count * source.commands.len() as f64 > LIMIT as f64 {
                return Err("Vector brush scatter budget exceeded".into());
            }
            let xc = (xmin + xmax) / 2.;
            for i in 0..count as usize {
                let s_dist = i as f64 * brush.spacing;
                let (p, t) = track.frame(s_dist, &mut work)?;
                let frac = (s_dist / track.length.max(1e-9)).clamp(0., 1.);
                let (tilt_rot, tilt_w) = tilt_factors(brush, frac);
                let angle = brush.rotation
                    + tilt_rot
                    + random(&mut seed) * brush.rotation_variance
                    + if brush.follow_tangent {
                        t.y.atan2(t.x)
                    } else {
                        0.
                    };
                let jitter_scale = 1. + random(&mut seed) * brush.scale_variance;
                let jitter_normal = random(&mut seed) * brush.scatter;
                let (w_scale, w_shift) = if width_profile.is_empty() {
                    (1., 0.)
                } else {
                    let (left, right) = profile_widths(width_profile, frac, track.closed);
                    ((left + right) * 0.5, (left - right) * 0.25 * brush.width)
                };
                if w_scale <= 1e-9 {
                    continue;
                }
                let scale = brush.width * w_scale * tilt_w / (ymax - ymin) * jitter_scale;
                let normal = jitter_normal + w_shift;
                let (s, c) = angle.sin_cos();
                transformed(
                    &source,
                    Transform([
                        scale * c,
                        scale * s,
                        -scale * s,
                        scale * c,
                        p.x - t.y * normal - scale * c * xc + scale * s * yc,
                        p.y + t.x * normal - scale * s * xc - scale * c * yc,
                    ]),
                    &mut out,
                )?;
            }
        }
    }
    if !saw_track {
        return Err("Vector brush guide is degenerate".into());
    }
    Ok(out)
}

/// Per-layer geometry of a compound brush, in `brush.layers` order. The SVG
/// serializer paints every layer with its authored color/opacity instead of
/// flattening the compound outline onto the node's first fill.
pub fn layer_paths(
    guide: &Network,
    brush: &VectorBrush,
    width_profile: &[WidthPoint],
    dynamic: Option<&DynamicStroke>,
    stroke_width: f64,
) -> Result<Vec<(Path, String, f32)>, String> {
    if brush.layers.is_empty() {
        return Ok(Vec::new());
    }
    brush.validate()?;
    check_network(guide)?;
    let mut guide_path = guide.paths()?.1;
    if let Some(dyn_stroke) = dynamic {
        let bw = if stroke_width > 0. {
            stroke_width
        } else {
            brush.width
        };
        guide_path = apply_dynamic_stroke(&guide_path, dyn_stroke, bw)?;
    }
    let subpaths = split_subpaths(&guide_path);
    if subpaths.is_empty() {
        return Err("Vector brush requires at least one nondegenerate guide contour".into());
    }
    let shared_bounds = compute_shared_layer_bounds(brush)?;
    let mut out = Vec::with_capacity(brush.layers.len());
    for layer in &brush.layers {
        let commands = single_source_paths(
            &subpaths,
            &layer.source,
            Some(shared_bounds),
            brush,
            width_profile,
        )?;
        out.push((
            Path {
                commands,
                ..Path::default()
            },
            layer.color.clone(),
            layer.opacity.clamp(0.0, 1.0) as f32,
        ));
    }
    Ok(out)
}

// Validation, bounds, SVG and tile compilation can all expand the same
// curved brush. Reuse a short history of successful outlines on this thread.
// Limit both the key and retained commands, independent of document limits.
#[derive(Default)]
struct StretchKey(Vec<u8>);

impl std::io::Write for StretchKey {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > 256 * 1024 - self.0.len() {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[derive(Default)]
struct StretchCache {
    recent: std::collections::VecDeque<(Vec<u8>, Path)>,
    bytes: usize,
}

impl StretchCache {
    const MAX_BYTES: usize = 1024 * 1024 + 256 * 1024;
    fn size(key: &[u8], path: &Path) -> usize {
        key.len() + std::mem::size_of_val(path.commands.as_slice())
    }

    fn get(&mut self, key: &[u8]) -> Option<Path> {
        let index = self.recent.iter().position(|(old, _)| old == key)?;
        let hit = self.recent.remove(index)?;
        let result = hit.1.clone();
        self.recent.push_front(hit);
        Some(result)
    }

    fn insert(&mut self, key: Vec<u8>, path: &Path) {
        let bytes = Self::size(&key, path);
        if bytes > Self::MAX_BYTES {
            return;
        }
        while self.recent.len() >= 16 || self.bytes + bytes > Self::MAX_BYTES {
            let Some((old, outline)) = self.recent.pop_back() else {
                break;
            };
            self.bytes -= Self::size(&old, &outline);
        }
        self.recent
            .push_front((key.into_boxed_slice().into_vec(), path.clone()));
        self.bytes += bytes;
    }
}

thread_local! {
    static STRETCH_CACHE: std::cell::RefCell<StretchCache> = std::cell::RefCell::default();
}

fn stretch_key(guide: &Network, brush: &VectorBrush, profile: &[WidthPoint]) -> Option<Vec<u8>> {
    let mut key = StretchKey::default();
    serde_json::to_writer(&mut key, &(guide, brush, profile)).ok()?;
    Some(key.0)
}

pub fn node_paths(
    guide: &Network,
    brush: &VectorBrush,
    width_profile: &[WidthPoint],
    dynamic: Option<&DynamicStroke>,
    stroke_width: f64,
) -> Result<Path, String> {
    brush.validate()?;
    check_network(guide)?;
    // Dynamic stroke width participates in guide construction. Bypass reuse
    // for dynamic and compound inputs so their independent budgets still run.
    let key = if brush.mode == "stretch" && brush.layers.is_empty() && dynamic.is_none() {
        stretch_key(guide, brush, width_profile)
    } else {
        None
    };
    if let Some(key) = &key
        && let Some(hit) = STRETCH_CACHE.with_borrow_mut(|cache| cache.get(key))
    {
        return Ok(hit);
    }
    let mut guide_path = guide.paths()?.1;
    if let Some(dyn_stroke) = dynamic {
        let bw = if stroke_width > 0. {
            stroke_width
        } else {
            brush.width
        };
        guide_path = apply_dynamic_stroke(&guide_path, dyn_stroke, bw)?;
    }
    let subpaths = split_subpaths(&guide_path);
    if subpaths.is_empty() {
        return Err("Vector brush requires at least one nondegenerate guide contour".into());
    }
    if brush.layers.is_empty() {
        let commands = single_source_paths(
            &subpaths,
            &brush.source,
            brush.source_bounds,
            brush,
            width_profile,
        )?;
        let path = Path {
            commands,
            ..Path::default()
        };
        if let Some(key) = key
            && std::mem::size_of_val(path.commands.as_slice()) <= 1024 * 1024
        {
            STRETCH_CACHE.with_borrow_mut(|cache| cache.insert(key, &path));
        }
        return Ok(path);
    }
    let _ = oriented_closed_source(&brush.source)?;
    let shared_bounds = Some(compute_shared_layer_bounds(brush)?);
    let mut combined = Vec::new();
    for layer in &brush.layers {
        let cmds = single_source_paths(
            &subpaths,
            &layer.source,
            shared_bounds,
            brush,
            width_profile,
        )?;
        if combined.len() + cmds.len() > LIMIT {
            return Err("Vector brush output budget exceeded".into());
        }
        combined.extend(cmds);
    }
    Ok(Path {
        commands: combined,
        ..Path::default()
    })
}

pub fn has_layered_brushes(doc: &crate::scene::Document) -> bool {
    doc.nodes.values().any(|n| {
        n.vector_brush
            .as_ref()
            .is_some_and(|b| !b.layers.is_empty())
    })
}

/// Expand multi-color compound vector brushes into disposable render-snapshot
/// `group` + per-layer `vector` children, preserving hit-test origin (`repeat_origin`).
pub fn resolve_layers(doc: &mut crate::scene::Document) -> Result<(), String> {
    if !has_layered_brushes(doc) {
        return Ok(());
    }
    let target_ids: Vec<String> = doc
        .nodes
        .iter()
        .filter(|(_, n)| {
            n.vector_brush
                .as_ref()
                .is_some_and(|b| !b.layers.is_empty())
        })
        .map(|(id, _)| id.clone())
        .collect();

    for id in target_ids {
        let node = doc
            .nodes
            .get(&id)
            .cloned()
            .ok_or("Missing layered brush node")?;
        let brush = node
            .vector_brush
            .as_deref()
            .ok_or("Missing vector brush payload")?;
        let guide = node
            .network
            .as_ref()
            .ok_or("Layered vector brush requires a guide network")?
            .clone();
        let shared_bounds = compute_shared_layer_bounds(brush)?;
        let origin = node.repeat_origin.clone().or_else(|| Some(id.clone()));
        let mut child_ids = Vec::with_capacity(brush.layers.len());

        for (idx, layer) in brush.layers.iter().enumerate() {
            let child_id = crate::repeat::derived_id(&format!("brush.layer.v1/{id}:{idx}"));
            if doc.nodes.contains_key(&child_id) {
                return Err("Layered brush identifier collision".into());
            }
            let mut single_brush = brush.clone();
            single_brush.source = layer.source.clone();
            single_brush.source_bounds = Some(shared_bounds);
            single_brush.layers.clear();

            let mut child = crate::facet::sample_node(&child_id, "vector");
            child.name = format!("{} Layer {}", node.name, idx + 1);
            child.visible = true;
            child.width = node.width;
            child.height = node.height;
            child.transform = Transform::default();
            child.network = Some(guide.clone());
            child.dynamic_stroke = node.dynamic_stroke.clone();
            child.vector_brush = Some(Box::new(single_brush));
            child.repeat_origin = origin.clone();
            child.fills = vec![crate::scene::Paint {
                transform: None,
                id: format!("{child_id}-fill"),
                kind: "solid".into(),
                color: layer.color.clone(),
                opacity: layer.opacity.clamp(0.0, 1.0),
                visible: true,
                angle: 0.0,
                stops: Vec::new(),
                image: None,
                video: None,
                video_settings: None,
                fit: "cover".into(),
                blend: "normal".into(),
                adjust: None,
                tile: None,
                color_interpolation: None,
                spread_method: None,
                source_node_id: None,
                mesh: None,
                shader: None,
            }];
            child.strokes = if node.brush_width_profile().is_empty() {
                Vec::new()
            } else {
                let mut carrier = node.strokes[0].clone();
                carrier.visible = false;
                vec![carrier]
            };
            doc.nodes.insert(child_id.clone(), child);
            child_ids.push(child_id);
        }

        if let Some(group) = doc.nodes.get_mut(&id) {
            group.kind = "group".into();
            group.network = None;
            group.vector_brush = None;
            group.dynamic_stroke = None;
            group.fills.clear();
            group.strokes.clear();
            group.children = child_ids;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guide_norm_handles_exact_squares_and_extreme_magnitudes() {
        for scale in [2_f64.powi(-150), 1., 2_f64.powi(150)] {
            for (x, y, expected) in [(3., 4., 5.), (12., 5., 13.), (8., 15., 17.)] {
                for (a, b) in [(x, y), (-y, x), (y, -x)] {
                    assert_eq!(
                        guide_hypot(a * scale, b * scale).to_bits(),
                        (expected * scale).to_bits()
                    );
                }
            }
        }
        for (a, b) in [
            (0., -0.),
            (1e-170, 1e-171),
            (f64::MAX, 1.),
            (1., f64::INFINITY),
        ] {
            assert_eq!(guide_hypot(a, b).to_bits(), a.hypot(b).to_bits());
        }
    }

    #[test]
    fn warm_arc_brackets_preserve_bits_and_charge_cold_work() {
        let tol = ARC_ERROR / 64.;
        let mut curve = Curve([
            Point::new(-0., 0.),
            Point::new(2., 5.),
            Point::new(4., -6.),
            Point::new(10., 1.),
        ]);
        for y in [5., 5.1, -0., 0.] {
            curve.0[1].y = y;
            let mut cost = 0;
            let expected = curve.measure_bounds(tol, 0, &mut cost).unwrap();
            for _ in 0..2 {
                let mut work = 7;
                let actual = curve.bounds(tol, 0, &mut work).unwrap();
                assert_eq!(actual.0.to_bits(), expected.0.to_bits());
                assert_eq!(actual.1.to_bits(), expected.1.to_bits());
                assert_eq!(work, cost + 7);
            }
            let mut work = WORK_LIMIT - cost;
            assert_eq!(curve.bounds(tol, 0, &mut work).unwrap(), expected);
            assert_eq!(work, WORK_LIMIT);
            work = WORK_LIMIT - cost + 1;
            assert!(curve.bounds(tol, 0, &mut work).is_err());
            assert_eq!(work, WORK_LIMIT + 1);
        }
    }

    #[test]
    fn recent_stretches_keep_hot_entries_and_evict_by_total_size() {
        let mut cache = StretchCache::default();
        let empty = Path::default();
        for i in 0..16 {
            cache.insert(vec![i], &empty);
        }
        assert!(cache.get(&[0]).is_some());
        cache.insert(vec![16], &empty);
        assert!(cache.get(&[1]).is_none());
        assert!(cache.get(&[0]).is_some());
        for i in 20..30 {
            cache.insert(vec![i; 256 * 1024], &empty);
            assert!(cache.bytes <= StretchCache::MAX_BYTES);
        }
        assert_eq!(cache.recent.len(), 5);
        assert!(cache.get(&[0]).is_none());
    }

    #[test]
    fn cubic_length_bracket_and_inverse_are_bounded_at_high_zoom() {
        let c = Curve([
            Point::new(-20., 0.),
            Point::new(-20., 100.),
            Point::new(80., 100.),
            Point::new(80., 0.),
        ]);
        let mut work = 0;
        let (l, h) = c.bounds(ARC_ERROR, 0, &mut work).unwrap();
        // This symmetric cubic has analytic length 200 and midpoint (30,75).
        assert!(l <= 200. + 1e-10 && h >= 200. - 1e-10);
        assert!(h - l <= ARC_ERROR * 1.001);
        let (p, t) = c.at_distance(100., &mut work).unwrap();
        assert!(distance(p, Point::new(30., 75.)) * 32. < 0.001);
        assert!(distance(t, Point::new(1., 0.)) < 1e-6);
    }
    #[test]
    fn nonuniform_collinear_cubic_uses_arc_length_not_parameter() {
        let c = Curve([
            Point::new(0., 0.),
            Point::new(0., 0.),
            Point::new(0., 0.),
            Point::new(100., 0.),
        ]);
        let mut work = 0;
        let (p, _) = c.at_distance(50., &mut work).unwrap();
        assert!((p.x - 50.).abs() < ARC_ERROR * 2.);
    }
    #[test]
    fn arc_budget_never_silently_degrades() {
        let c = Curve([
            Point::new(0., 0.),
            Point::new(0., 100.),
            Point::new(100., 100.),
            Point::new(100., 0.),
        ]);
        let mut work = WORK_LIMIT;
        assert!(c.bounds(ARC_ERROR, 0, &mut work).is_err());
    }
    #[test]
    fn stretch_setup_stays_bounded() {
        let path = Path {
            commands: vec![
                Command::Move(Point::new(0., 0.)),
                Command::Cubic(
                    Point::new(0., 40.),
                    Point::new(40., 40.),
                    Point::new(40., 0.),
                ),
            ],
            ..Path::default()
        };
        let mut work = 0;
        let track = Track::new(&path, ARC_ERROR, &mut work).unwrap();
        assert!(
            track.segments.len() < 20000,
            "arc-length leaves {}",
            track.segments.len()
        );
        assert!(work < WORK_LIMIT);
    }

    fn test_network(points: &[(f64, f64)], closed: bool) -> Network {
        serde_json::from_value(serde_json::json!({
            "vertices": points.iter().enumerate().map(|(i, (x, y))| {
                serde_json::json!({"id": i.to_string(), "x": x, "y": y})
            }).collect::<Vec<_>>(),
            "edges": (0..points.len() - usize::from(!closed)).map(|i| {
                serde_json::json!({"id": format!("e{i}"), "from": i.to_string(), "to": ((i + 1) % points.len()).to_string()})
            }).collect::<Vec<_>>(),
            "fillRule": "nonzero"
        }))
        .unwrap()
    }

    fn test_stretch_brush(source: Network, width: f64) -> VectorBrush {
        VectorBrush {
            source,
            mode: "stretch".into(),
            direction: None,
            width,
            spacing: 10.,
            seed: 0,
            rotation: 0.,
            rotation_variance: 0.,
            scale_variance: 0.,
            scatter: 0.,
            follow_tangent: true,
            source_bounds: None,
            layers: vec![],
            tilt_angle: 0.,
            tilt_scale: 0.,
            tilt_samples: vec![],
        }
    }

    fn min_distance_to_contour(path: &Path, point: Point) -> f64 {
        let flat = path.flatten(Transform::default(), 1e-6).unwrap();
        let mut best = f64::MAX;
        for contour in flat {
            for window in contour.points.windows(2) {
                let (a, b) = (window[0], window[1]);
                let chord = b - a;
                let denom = chord.dot(chord).max(1e-30);
                let t = ((point - a).dot(chord) / denom).clamp(0., 1.);
                best = best.min((point - a.lerp(b, t)).length());
            }
        }
        best
    }

    #[test]
    fn high_curvature_tight_stretch_stays_certified_and_renders() {
        // Regression for #6844 (Vector 3743 / Vector 7500 / Vector 3811):
        // High |kappa * h| on a tight cubic bend must scale arc-length inversion
        // tolerance by 1 / (1 + |kappa| * max_h) so mapped samples stay within
        // FIT_ERROR instead of failing `samples_ok` and exhausting fit depth.
        let mut guide = test_network(&[(0., 0.), (12., 12.)], false);
        guide.edges[0].c1 = Some(Point::new(0.02, 12.0));
        guide.edges[0].c2 = Some(Point::new(0.08, 0.02));
        let source = test_network(
            &[
                (0., -1.),
                (25., -3.),
                (50., -2.),
                (75., -3.),
                (100., -1.),
                (100., 1.),
                (75., 3.),
                (50., 2.),
                (25., 3.),
                (0., 1.),
            ],
            true,
        );
        let brush = test_stretch_brush(source, 12.);
        let mapped = paths(&guide, &brush).expect("high-curvature stretch must succeed");
        assert!(mapped.commands.iter().any(|c| matches!(c, Command::Cubic(..))));

        let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 15,
            "id": "d",
            "name": "HighCurvatureBrush",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["n"]}],
            "nodes": {
                "n": {
                    "id": "n", "kind": "vector", "width": 40, "height": 40,
                    "transform": [1, 0, 0, 1, 16, 16],
                    "fills": [{"kind": "solid", "color": "#426bdf"}],
                    "network": guide,
                    "vectorBrush": brush
                }
            }
        }))
        .unwrap();
        doc.validate().expect("document validation must pass");
        let mut engine = crate::Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let opts = crate::RenderOptions {
            page_id: "p".into(),
            width: 64,
            height: 64,
            view: crate::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::FigmaSoftware,
            interactive_effects: false,
            checkerboard: false,
        };
        let rgba = engine.render(&opts).unwrap();
        assert!(
            rgba.chunks_exact(4).any(|p| p[3] > 0),
            "rendered pixels must be non-empty"
        );
        assert!(!engine.compile_gpu(&opts).unwrap().curves.is_empty());
    }

    #[test]
    fn g1_curvature_jump_and_long_multi_edge_guide_stay_within_budgets() {
        // Regression for #6844 (Simplify / Hello):
        // 1. G1-continuous / G2-discontinuous curvature jumps split at curvature knots
        //    instead of straddling a derivative discontinuity in M(s).
        // 2. A 128-edge curved guide with a 200-edge textured brush source stays
        //    within Track leaf, work, and output budgets.
        let mut pts = Vec::with_capacity(129);
        for i in 0..=128 {
            let x = i as f64 * 4.8;
            let y = 80. + (i as f64 * 0.45).sin() * 42.;
            pts.push((x, y));
        }
        let mut guide = test_network(&pts, false);
        for (i, edge) in guide.edges.iter_mut().enumerate() {
            let (x0, y0) = pts[i];
            let (x1, y1) = pts[i + 1];
            if i == 10 {
                // High-curvature incoming bend (kappa ~ 450, matching Simplify's
                // real G1-not-G2 join) meeting a flat G1-continuous outgoing edge.
                edge.c1 = Some(Point::new(x0 + 1.5, y0));
                edge.c2 = Some(Point::new(x1 - 0.15, y1));
            } else if i == 11 {
                edge.c1 = Some(Point::new(x0 + 2.0, y0));
                edge.c2 = Some(Point::new(x1 - 2.0, y1));
            } else {
                let amp = if i % 2 == 0 { 18. } else { -18. };
                edge.c1 = Some(Point::new(x0 + (x1 - x0) * 0.35, y0 + amp));
                edge.c2 = Some(Point::new(x0 + (x1 - x0) * 0.65, y1 - amp));
            }
        }
        let mut src_pts = Vec::with_capacity(200);
        for i in 0..100 {
            src_pts.push((i as f64, -4. - ((i % 7) as f64) * 0.25));
        }
        for i in (0..100).rev() {
            src_pts.push((i as f64, 4. + ((i % 5) as f64) * 0.3));
        }
        let brush = test_stretch_brush(test_network(&src_pts, true), 16.);
        let mapped = paths(&guide, &brush).expect("128-edge G1-jump brush must succeed");
        assert!(mapped.commands.len() > 200);
        assert!(mapped.commands.iter().any(|c| matches!(c, Command::Cubic(..))));
    }

    #[test]
    fn retracted_bezier_handles_at_start_and_end_preserve_forward_tangent() {
        // Regression for #6844 (Vector subpaths with p[0]==p[1] or p[2]==p[3]):
        // At t=1 with d1(1)==0, forward tangent follows -d2(1) rather than +d2(1),
        // avoiding a bogus 180-degree reversal arc and infinite-curvature stalls.
        let mut guide = test_network(&[(0., 0.), (30., 12.), (60., 24.)], false);
        guide.edges[0].c1 = Some(Point::new(10., 4.));
        guide.edges[0].c2 = Some(Point::new(30., 12.));
        guide.edges[1].c1 = Some(Point::new(30., 12.));
        guide.edges[1].c2 = Some(Point::new(50., 20.));
        let source = test_network(&[(-2., -1.), (2., -1.), (2., 1.), (-2., 1.)], true);
        let brush = test_stretch_brush(source, 4.);
        let mapped = paths(&guide, &brush).expect("retracted-handle stretch must succeed");
        assert!(
            !mapped.commands.iter().any(|c| matches!(
                c,
                Command::Arc { sweep, .. } if (sweep.abs() - std::f64::consts::PI).abs() < 0.1
            )),
            "collinear retracted handles must not emit a bogus 180-degree reversal arc"
        );
        let dir = Point::new(30., 12.) * (1. / 30_f64.hypot(12.));
        let normal = Point::new(-dir.y, dir.x);
        let expected = Point::new(30., 12.) + normal * 2.;
        assert!(
            min_distance_to_contour(&mapped, expected) < 1e-4,
            "retracted-handle offset drifted from expected normal"
        );
    }

    #[test]
    fn zero_length_cubic_edge_is_skipped_while_all_degenerate_fails_closed() {
        let mut guide = test_network(&[(0., 0.), (0., 0.), (40., 10.)], false);
        guide.edges[0].c1 = Some(Point::new(0., 0.));
        guide.edges[0].c2 = Some(Point::new(0., 0.));
        guide.edges[1].c1 = Some(Point::new(15., 20.));
        guide.edges[1].c2 = Some(Point::new(30., 20.));
        let source = test_network(&[(-2., -1.), (2., -1.), (2., 1.), (-2., 1.)], true);
        let brush = test_stretch_brush(source, 6.);
        assert!(paths(&guide, &brush).is_ok());

        let mut all_zero = test_network(&[(5., 5.), (5., 5.)], false);
        all_zero.edges[0].c1 = Some(Point::new(5., 5.));
        all_zero.edges[0].c2 = Some(Point::new(5., 5.));
        assert!(paths(&all_zero, &brush).is_err());
    }
}
