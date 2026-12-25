//! Curved, corner, cusp and closed Stretch.
//!
//! Straight forward-only guides never reach this module. Everywhere else the
//! source maps by certified arc length and the left normal:
//! `M(x,y) = P(s) + N(s) * h(y)`, `s = (x-xmin) * L / (xmax-xmin)`,
//! `h = (y-yc) * width / (ymax-ymin)`.
//! A tangent break uses the outgoing normal, matching Scatter joins. An outline
//! that crosses the break inserts the circular arc swept by that normal through
//! the guide's signed turn. An exact reversal (no signed cross) sweeps `+π`.
//!
//! Straight pieces are exact affine images of source de Casteljau pieces, so
//! source cubics are not flattened. Curved pieces are Hermite cubics whose
//! deviation from `M` is at most [`super::ARC_ERROR`], on top of the existing
//! inverse-length budget, for a total of `2 * ARC_ERROR` local units. A budget
//! miss rejects the brush instead of coarsening it.
use super::{ARC_ERROR, Curve, LIMIT, Point, Segment, Track, WORK_LIMIT};
use crate::{path::Command, stroke::WidthPoint};

const FIT_ERROR: f64 = ARC_ERROR;

#[derive(Clone, Copy, Debug)]
struct Iv {
    lo: f64,
    hi: f64,
}
impl Iv {
    #[cfg_attr(target_arch = "wasm32", inline(always))]
    fn new(a: f64, b: f64) -> Self {
        if !a.is_finite() || !b.is_finite() {
            return Self::unbounded();
        }
        if a <= b {
            Self { lo: a, hi: b }
        } else {
            Self { lo: b, hi: a }
        }
    }
    fn pt(x: f64) -> Self {
        if x.is_finite() {
            Self { lo: x, hi: x }
        } else {
            Self::unbounded()
        }
    }
    fn zero() -> Self {
        Self { lo: 0., hi: 0. }
    }
    fn unbounded() -> Self {
        Self {
            lo: f64::NEG_INFINITY,
            hi: f64::INFINITY,
        }
    }
    fn is_bounded(self) -> bool {
        self.lo.is_finite() && self.hi.is_finite()
    }
    fn width(self) -> f64 {
        self.hi - self.lo
    }
    fn abs_max(self) -> f64 {
        self.lo.abs().max(self.hi.abs())
    }
    fn union(self, other: Self) -> Self {
        Self {
            lo: self.lo.min(other.lo),
            hi: self.hi.max(other.hi),
        }
    }
    fn add(self, other: Self) -> Self {
        Self::new(self.lo + other.lo, self.hi + other.hi)
    }
    fn sub(self, other: Self) -> Self {
        Self::new(self.lo - other.hi, self.hi - other.lo)
    }
    fn neg(self) -> Self {
        Self {
            lo: -self.hi,
            hi: -self.lo,
        }
    }
    fn scale(self, k: f64) -> Self {
        if !k.is_finite() {
            return Self::unbounded();
        }
        if k >= 0. {
            Self::new(self.lo * k, self.hi * k)
        } else {
            Self::new(self.hi * k, self.lo * k)
        }
    }
    #[cfg_attr(target_arch = "wasm32", inline(always))]
    fn mul(self, other: Self) -> Self {
        if !self.is_bounded() || !other.is_bounded() {
            return Self::unbounded();
        }
        // Strictly signed intervals have known extrema. Select the same
        // endpoint products as the general case, leaving signed zero and
        // crossing intervals on the four-product path.
        if self.lo > 0. {
            if other.lo > 0. {
                return Self::new(self.lo * other.lo, self.hi * other.hi);
            }
            if other.hi < 0. {
                return Self::new(self.hi * other.lo, self.lo * other.hi);
            }
        } else if self.hi < 0. {
            if other.lo > 0. {
                return Self::new(self.lo * other.hi, self.hi * other.lo);
            }
            if other.hi < 0. {
                return Self::new(self.hi * other.hi, self.lo * other.lo);
            }
        }
        let v = [
            self.lo * other.lo,
            self.lo * other.hi,
            self.hi * other.lo,
            self.hi * other.hi,
        ];
        Self::new(
            v.into_iter().fold(f64::INFINITY, f64::min),
            v.into_iter().fold(f64::NEG_INFINITY, f64::max),
        )
    }
    fn recip(self) -> Self {
        if self.lo > 0. || self.hi < 0. {
            Self::new(1. / self.hi, 1. / self.lo)
        } else {
            Self::unbounded()
        }
    }
    fn div(self, other: Self) -> Self {
        self.mul(other.recip())
    }
    fn sqr(self) -> Self {
        if !self.is_bounded() {
            return Self::unbounded();
        }
        if self.lo >= 0. {
            Self::new(self.lo * self.lo, self.hi * self.hi)
        } else if self.hi <= 0. {
            Self::new(self.hi * self.hi, self.lo * self.lo)
        } else {
            Self::new(0., self.lo.abs().max(self.hi.abs()).powi(2))
        }
    }
    fn sqrt(self) -> Self {
        if self.hi < 0. || !self.hi.is_finite() {
            return Self::unbounded();
        }
        let lo = if self.lo <= 0. { 0. } else { self.lo.sqrt() };
        Self::new(lo, self.hi.max(0.).sqrt())
    }
}

#[derive(Clone, Copy, Debug)]
struct Iv2 {
    x: Iv,
    y: Iv,
}
impl Iv2 {
    fn new(x: Iv, y: Iv) -> Self {
        Self { x, y }
    }
    fn add(self, other: Self) -> Self {
        Self::new(self.x.add(other.x), self.y.add(other.y))
    }
    fn sub(self, other: Self) -> Self {
        Self::new(self.x.sub(other.x), self.y.sub(other.y))
    }
    #[cfg_attr(target_arch = "wasm32", inline(always))]
    fn scale(self, k: Iv) -> Self {
        Self::new(self.x.mul(k), self.y.mul(k))
    }
    fn hypot_upper(self) -> f64 {
        super::vector_length(Point::new(self.x.abs_max(), self.y.abs_max()))
    }
}

fn binom(n: usize, k: usize) -> f64 {
    const C: [[u64; 8]; 8] = [
        [1, 0, 0, 0, 0, 0, 0, 0],
        [1, 1, 0, 0, 0, 0, 0, 0],
        [1, 2, 1, 0, 0, 0, 0, 0],
        [1, 3, 3, 1, 0, 0, 0, 0],
        [1, 4, 6, 4, 1, 0, 0, 0],
        [1, 5, 10, 10, 5, 1, 0, 0],
        [1, 6, 15, 20, 15, 6, 1, 0],
        [1, 7, 21, 35, 35, 21, 7, 1],
    ];
    C[n][k] as f64
}

fn poly_eval(c: &[f64], t: f64) -> f64 {
    let Some((&leading, rest)) = c.split_last() else {
        return 0.;
    };
    // At guide endpoints the product is exact, including signed zero. Avoid
    // emulating fused multiply-add in WASM for every derivative at 0 and 1.
    let mut y = 0. * t + leading;
    if t == 0. || t == 1. {
        for &ck in rest.iter().rev() {
            y = y * t + ck;
        }
        return y;
    }
    for &ck in rest.iter().rev() {
        y = y.mul_add(t, ck);
    }
    y
}
fn poly_deriv(c: &[f64]) -> Vec<f64> {
    c.iter()
        .enumerate()
        .skip(1)
        .map(|(i, &a)| a * i as f64)
        .collect()
}
fn poly_mul(a: &[f64], b: &[f64]) -> Vec<f64> {
    if a.is_empty() || b.is_empty() {
        return vec![0.];
    }
    let mut out = vec![0.; a.len() + b.len() - 1];
    for (i, &x) in a.iter().enumerate() {
        for (j, &y) in b.iter().enumerate() {
            out[i + j] += x * y;
        }
    }
    out
}

/// Outer enclosure of a polynomial on `[a,b]`. Splitting tightens it; the slope
/// bound stays valid even when subdivision stops.
fn poly_range(c: &[f64], a: f64, b: f64) -> Iv {
    poly_range_depth(c, a, b, 0)
}
fn poly_range_depth(c: &[f64], a: f64, b: f64, depth: u32) -> Iv {
    if !(a.is_finite() && b.is_finite()) || a > b {
        return Iv::unbounded();
    }
    if c.is_empty() {
        return Iv::zero();
    }
    if c.len() == 1 {
        return Iv::pt(c[0]);
    }
    poly_range_with_endpoints(c, a, b, poly_eval(c, a), poly_eval(c, b), depth)
}

// Both halves evaluate the same polynomial. Carry the original endpoint bits
// through subdivision and evaluate their shared midpoint only once.
fn poly_range_with_endpoints(c: &[f64], a: f64, b: f64, pa: f64, pb: f64, depth: u32) -> Iv {
    if !pa.is_finite() || !pb.is_finite() {
        return Iv::unbounded();
    }
    let derivative = if depth >= 10 {
        let scale = a.abs().max(b.abs()).max(1.);
        let mut magnitude = 0.;
        let mut power = 1.;
        for coefficient in poly_deriv(c) {
            magnitude += coefficient.abs() * power;
            power *= scale;
        }
        Iv::new(-magnitude, magnitude)
    } else if c.len() == 2 {
        Iv::pt(c[1])
    } else if c.len() == 3 {
        poly_range_depth(&[c[1], c[2] * 2.], a, b, depth + 1)
    } else if c.len() == 4 {
        poly_range_depth(&[c[1], c[2] * 2., c[3] * 3.], a, b, depth + 1)
    } else {
        poly_range_depth(&poly_deriv(c), a, b, depth + 1)
    };
    if !derivative.is_bounded() {
        return Iv::unbounded();
    }
    let span = b - a;
    let upper = (pa + derivative.hi.max(0.) * span).min(pb + (-derivative.lo).max(0.) * span);
    let lower = (pa + derivative.lo.min(0.) * span).max(pb - derivative.hi.max(0.) * span);
    let bound = Iv::new(lower.min(pa).min(pb), upper.max(pa).max(pb));
    let ends = (pa - pb).abs();
    // A linear polynomial is already exact. Keep splitting only while the slope
    // bound still claims interior extrema beyond the endpoints.
    if depth < 8 && bound.width() > ends + 1e-9 * (1. + bound.abs_max()) && span > 1e-8 {
        let mid = (a + b) * 0.5;
        if !mid.is_finite() {
            return Iv::unbounded();
        }
        let pm = poly_eval(c, mid);
        return poly_range_with_endpoints(c, a, mid, pa, pm, depth + 1)
            .union(poly_range_with_endpoints(c, mid, b, pm, pb, depth + 1));
    }
    bound
}

// Only quadratic velocities and cubic source coordinates enter here.
// Derivatives above the polynomial degree are identically zero.
fn deriv_ranges<const D: usize>(poly: &[f64; D], t0: f64, t1: f64) -> [Iv; 5] {
    let mut current = *poly;
    let mut out = [Iv::zero(); 5];
    for (k, dst) in out.iter_mut().take(D).enumerate() {
        *dst = poly_range(&current[..D - k], t0, t1);
        for i in 1..D - k {
            current[i - 1] = current[i] * i as f64;
        }
    }
    out
}

fn mul_derivs<const N: usize>(a: &[Iv], b: &[Iv]) -> [Iv; N] {
    std::array::from_fn(|k| {
        let mut sum = Iv::zero();
        for i in 0..=k {
            sum = sum.add(a[i].mul(b[k - i]).scale(binom(k, i)));
        }
        sum
    })
}

fn div_derivs<const N: usize>(a: &[Iv], b: &[Iv]) -> [Iv; N] {
    let mut result = [Iv::zero(); N];
    result[0] = a[0].div(b[0]);
    for k in 1..N {
        let mut middle = Iv::zero();
        for i in 0..k {
            middle = middle.add(result[i].mul(b[k - i]).scale(binom(k, i)));
        }
        result[k] = a[k].sub(middle).div(b[0]);
    }
    result
}

fn sqrt_derivs(q: &[Iv; 4]) -> [Iv; 4] {
    let mut s = [Iv::zero(); 4];
    s[0] = q[0].sqrt();
    for k in 1..s.len() {
        let mut middle = Iv::zero();
        for i in 1..k {
            middle = middle.add(s[i].mul(s[k - i]).scale(binom(k, i)));
        }
        s[k] = q[k].sub(middle).div(s[0].scale(2.));
    }
    s
}

#[derive(Clone, Copy)]
struct GuideJet {
    tangent: Iv2,
    normal: Iv2,
    kappa: Iv,
    kappa_s: Iv,
    kappa_ss: Iv,
    kappa_sss: Iv,
}
fn guide_jet(points: [Point; 4], t0: f64, t1: f64) -> GuideJet {
    let a = points[1] - points[0];
    let b = points[2] - points[1];
    let c = points[3] - points[2];
    let dx = [3. * a.x, 6. * (b.x - a.x), 3. * (a.x - 2. * b.x + c.x)];
    let dy = [3. * a.y, 6. * (b.y - a.y), 3. * (a.y - 2. * b.y + c.y)];
    // The fourth-order fit consumes curvature through its third derivative.
    // Each conversion from t to arc length consumes one derivative. Higher
    // orders never contribute to a lower one in these triangular recurrences.
    let dx_d = deriv_ranges(&dx, t0, t1);
    let dy_d = deriv_ranges(&dy, t0, t1);
    let x_sq = mul_derivs::<4>(&dx_d, &dx_d);
    let y_sq = mul_derivs::<4>(&dy_d, &dy_d);
    let speed_sq = std::array::from_fn(|i| x_sq[i].add(y_sq[i]));
    let sigma = sqrt_derivs(&speed_sq);
    let gx = dx_d[0];
    let gy = dy_d[0];
    let tangent = Iv2::new(gx.div(sigma[0]), gy.div(sigma[0]));
    let normal = Iv2::new(tangent.y.neg(), tangent.x);
    let left = mul_derivs::<4>(&dx_d, &dy_d[1..]);
    let right = mul_derivs::<4>(&dy_d, &dx_d[1..]);
    let cross: [Iv; 4] = std::array::from_fn(|i| left[i].sub(right[i]));
    let sigma3 = mul_derivs::<4>(&speed_sq, &sigma);
    let kappa_t = div_derivs::<4>(&cross, &sigma3);
    let kappa_s_t = div_derivs::<3>(&kappa_t[1..], &sigma);
    let kappa_ss_t = div_derivs::<2>(&kappa_s_t[1..], &sigma);
    let kappa_sss_t = div_derivs::<1>(&kappa_ss_t[1..], &sigma);
    GuideJet {
        tangent,
        normal,
        kappa: kappa_t[0],
        kappa_s: kappa_s_t[0],
        kappa_ss: kappa_ss_t[0],
        kappa_sss: kappa_sss_t[0],
    }
}

fn chain4(f: &[Iv2; 5], s: &[Iv; 5]) -> Iv2 {
    // Fourth u-derivative of F(s(u)). f[k] = d^k F/ds^k, s[k] = d^k s/du^k.
    let s1 = s[1];
    let s2 = s[2];
    let s3 = s[3];
    let s4 = s[4];
    f[4].scale(s1.sqr().sqr())
        .add(f[3].scale(s1.sqr().mul(s2).scale(6.)))
        .add(f[2].scale(s2.sqr().scale(3.).add(s1.mul(s3).scale(4.))))
        .add(f[1].scale(s4))
}

fn product4(n: &[Iv2; 5], h: &[Iv; 5]) -> Iv2 {
    let mut sum = Iv2::new(Iv::zero(), Iv::zero());
    for i in 0..=4 {
        sum = sum.add(n[i].scale(h[4 - i].scale(binom(4, i))));
    }
    sum
}

#[derive(Clone, Copy)]
enum Piece {
    Line { a: Point, b: Point },
    Cubic { p: [Point; 4] },
}
impl Piece {
    fn end(self, start: bool) -> Point {
        match self {
            Self::Line { a, b } => {
                if start {
                    a
                } else {
                    b
                }
            }
            Self::Cubic { p } => {
                if start {
                    p[0]
                } else {
                    p[3]
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Frame {
    point: Point,
    tangent: Point,
    normal: Point,
    kappa: f64,
    kappa_s: f64,
}

#[derive(Clone, Copy)]
struct FrameSample {
    segment: usize,
    distance: u64,
    frame: Frame,
}

fn cubic_at(p: [Point; 4], t: f64) -> (Point, Point, Point, Point) {
    let u = 1. - t;
    let b0 = u * u * u;
    let b1 = 3. * u * u * t;
    let b2 = 3. * u * t * t;
    let b3 = t * t * t;
    let point = p[0] * b0 + p[1] * b1 + p[2] * b2 + p[3] * b3;
    let a = p[1] - p[0];
    let b = p[2] - p[1];
    let c = p[3] - p[2];
    let d1 = a * (3. * u * u) + b * (6. * u * t) + c * (3. * t * t);
    let d2 = (p[2] - p[1] * 2. + p[0]) * (6. * u) + (p[3] - p[2] * 2. + p[1]) * (6. * t);
    let d3 = (p[3] - p[2] * 3. + p[1] * 3. - p[0]) * 6.;
    (point, d1, d2, d3)
}
fn line_at(a: Point, b: Point, t: f64) -> (Point, Point, Point, Point) {
    (a.lerp(b, t), b - a, Point::new(0., 0.), Point::new(0., 0.))
}

fn frame_from_derivatives(
    point: Point,
    d1: Point,
    d2: Point,
    d3: Point,
    at_end: bool,
) -> Frame {
    let speed = super::vector_length(d1);
    let mut tangent_vector = d1;
    let mut sigma = speed;
    if sigma < 1e-12 {
        // Taylor expansion at t = 1 - eps gives P'(1 - eps) = P'(1) - eps*P''(1) + (eps^2/2)*P'''(1),
        // so at a retracted end handle (d1(1) == 0) the forward tangent points along -d2(1).
        tangent_vector = if at_end { d2 * -1. } else { d2 };
        sigma = super::vector_length(tangent_vector);
    }
    if sigma < 1e-12 {
        tangent_vector = d3;
        sigma = super::vector_length(d3);
    }
    let tangent = if sigma > 0. {
        tangent_vector * (1. / sigma)
    } else {
        Point::new(1., 0.)
    };
    let normal = Point::new(-tangent.y, tangent.x);
    if speed < 1e-12 {
        return Frame {
            point,
            tangent,
            normal,
            kappa: 0.,
            kappa_s: 0.,
        };
    }
    let cross = d1.cross(d2);
    let kappa = cross / speed.powi(3);
    let numer = d1.cross(d3) * speed * speed - 3. * cross * d1.dot(d2);
    let kappa_s = numer / speed.powi(6);
    Frame {
        point,
        tangent,
        normal,
        kappa,
        kappa_s,
    }
}
fn frame_at_parameter(piece: Piece, t: f64) -> Frame {
    let (point, d1, d2, d3) = match piece {
        Piece::Line { a, b } => line_at(a, b, t),
        Piece::Cubic { p } => cubic_at(p, t),
    };
    frame_from_derivatives(point, d1, d2, d3, t > 0.5)
}

struct SpineSeg {
    piece: Piece,
    s0: f64,
    s1: f64,
    jet: GuideJet,
    s_tol: f64,
    bounds_tol: f64,
    gl_total: Option<f64>,
}
fn line_jet(a: Point, b: Point) -> GuideJet {
    let length = (b - a).length();
    let tangent = if length > 0. {
        (b - a) * (1. / length)
    } else {
        Point::new(1., 0.)
    };
    GuideJet {
        tangent: Iv2::new(Iv::pt(tangent.x), Iv::pt(tangent.y)),
        normal: Iv2::new(Iv::pt(-tangent.y), Iv::pt(tangent.x)),
        kappa: Iv::zero(),
        kappa_s: Iv::zero(),
        kappa_ss: Iv::zero(),
        kappa_sss: Iv::zero(),
    }
}
struct Corner {
    s: f64,
    x: f64,
    point: Point,
    normal_in: Point,
    normal_out: Point,
    theta: f64,
}

// A subdivision is identified by its guide segment and its path through
// Curve::split (root 1, left 2k, right 2k+1). All inverse lookups on a given
// segment use that segment's curvature-scaled tolerance. Cache only exact hits
// within this one immutable mapper.
#[derive(Clone, Copy)]
struct LengthEntry {
    segment: usize,
    path: u64,
    bounds: (f64, f64),
}

struct Mapper {
    lengths: Box<[std::cell::Cell<Option<LengthEntry>>]>,
    segs: Vec<SpineSeg>,
    corners: Vec<Corner>,
    curvature_knots: Vec<f64>,
    profile: Vec<WidthPoint>,
    profile_knots: Vec<f64>,
    closed: bool,
    width: f64,
    x_span: f64,
    xmin: f64,
    sx: f64,
    yc: f64,
    sy: f64,
    length: f64,
    samples: [std::cell::Cell<Option<FrameSample>>; 64],
}

fn tick(work: &mut usize) -> Result<(), String> {
    *work += 1;
    if *work > WORK_LIMIT {
        Err("Vector brush arc-length work budget exceeded".into())
    } else {
        Ok(())
    }
}

fn split_bezier(p: [Point; 4], t: f64) -> ([Point; 4], [Point; 4]) {
    let p01 = p[0].lerp(p[1], t);
    let p12 = p[1].lerp(p[2], t);
    let p23 = p[2].lerp(p[3], t);
    let p012 = p01.lerp(p12, t);
    let p123 = p12.lerp(p23, t);
    let mid = p012.lerp(p123, t);
    ([p[0], p01, p012, mid], [mid, p123, p23, p[3]])
}
fn sub_bezier(p: [Point; 4], u0: f64, u1: f64) -> [Point; 4] {
    let u0 = u0.clamp(0., 1.);
    let u1 = u1.clamp(u0, 1.);
    if u0 <= 1e-15 && u1 >= 1. - 1e-15 {
        return p;
    }
    let (_, right) = split_bezier(p, u0);
    let local = if u0 >= 1. {
        0.
    } else {
        ((u1 - u0) / (1. - u0)).clamp(0., 1.)
    };
    split_bezier(right, local).0
}

fn min_interior_speed(p: [Point; 4]) -> (f64, f64) {
    let a = p[1] - p[0];
    let b = p[2] - p[1];
    let c = p[3] - p[2];
    let dx = [3. * a.x, 6. * (b.x - a.x), 3. * (a.x - 2. * b.x + c.x)];
    let dy = [3. * a.y, 6. * (b.y - a.y), 3. * (a.y - 2. * b.y + c.y)];
    let dx2 = poly_mul(&dx, &dx);
    let dy2 = poly_mul(&dy, &dy);
    let mut speed_sq = vec![0.; dx2.len().max(dy2.len())];
    for (i, value) in dx2.iter().enumerate() {
        speed_sq[i] += value;
    }
    for (i, value) in dy2.iter().enumerate() {
        speed_sq[i] += value;
    }
    let derivative = poly_deriv(&speed_sq);
    let mut best = (0.5, f64::MAX);
    let mut candidates = vec![0., 1.];
    // Derivative is degree 3. Isolate its roots by the quadratic critical points of that cubic.
    if derivative.len() >= 2 {
        let second = poly_deriv(&derivative);
        if second.len() >= 3 && second[2].abs() > 1e-18 {
            let disc = second[1] * second[1] - 4. * second[2] * second[0];
            if disc >= 0. {
                let q = -0.5 * (second[1] + disc.sqrt().copysign(second[1]));
                if q != 0. {
                    candidates.push(q / second[2]);
                    candidates.push(second[0] / q);
                }
            }
        } else if second.len() >= 2 && second[1].abs() > 1e-18 {
            candidates.push(-second[0] / second[1]);
        }
    }
    candidates.retain(|t| (0. ..=1.).contains(t) && t.is_finite());
    candidates.sort_by(f64::total_cmp);
    candidates.dedup_by(|a, b| (*a - *b).abs() < 1e-8);
    for window in candidates.windows(2) {
        let (mut lo, mut hi) = (window[0], window[1]);
        let f = |t: f64| poly_eval(&derivative, t);
        if f(lo) == 0. {
            let speed = poly_eval(&speed_sq, lo).max(0.).sqrt();
            if speed < best.1 {
                best = (lo, speed);
            }
            continue;
        }
        if f(lo).signum() == f(hi).signum() {
            continue;
        }
        for _ in 0..40 {
            let mid = (lo + hi) * 0.5;
            if f(lo).signum() == f(mid).signum() {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let t = (lo + hi) * 0.5;
        let speed = poly_eval(&speed_sq, t).max(0.).sqrt();
        if speed < best.1 {
            best = (t, speed);
        }
    }
    for t in [0., 0.5, 1.] {
        let speed = poly_eval(&speed_sq, t).max(0.).sqrt();
        if speed < best.1 {
            best = (t, speed);
        }
    }
    best
}

/// The derivative of a cubic is a convex combination of its three
/// derivative controls. A strictly separated coordinate proves this piece
/// cannot contain a stationary point. Otherwise run the original root search.
fn possible_cusp(p: [Point; 4], threshold: f64) -> bool {
    let controls = [p[1] - p[0], p[2] - p[1], p[3] - p[2]];
    // The controls here are one third of the derivative, leaving a margin
    // over the stationary-speed threshold even at the extrema.
    !(controls.iter().all(|v| v.x > threshold)
        || controls.iter().all(|v| v.x < -threshold)
        || controls.iter().all(|v| v.y > threshold)
        || controls.iter().all(|v| v.y < -threshold))
}

fn cubic_arc_gl5(p: [Point; 4], t0: f64, t1: f64) -> f64 {
    const NODES: [f64; 5] = [
        -0.906179845938664,
        -0.5384693101056831,
        0.0,
        0.5384693101056831,
        0.906179845938664,
    ];
    const WEIGHTS: [f64; 5] = [
        0.23692688505618908,
        0.47862867049936647,
        0.5688888888888889,
        0.47862867049936647,
        0.23692688505618908,
    ];
    let a = p[1] - p[0];
    let b = p[2] - p[1];
    let c = p[3] - p[2];
    let half = (t1 - t0) * 0.5;
    let mid = (t0 + t1) * 0.5;
    let mut sum = 0.0;
    for (&x, &w) in NODES.iter().zip(&WEIGHTS) {
        let t = mid + half * x;
        let u = 1. - t;
        let d1 = a * (3. * u * u) + b * (6. * u * t) + c * (3. * t * t);
        sum += w * super::vector_length(d1);
    }
    sum * half
}

fn adaptive_gl5(
    p: [Point; 4],
    t0: f64,
    t1: f64,
    tol: f64,
    depth: u32,
    work: &mut usize,
) -> Result<Option<f64>, String> {
    tick(work)?;
    if (t1 - t0).abs() <= 1e-16 {
        return Ok(Some(0.));
    }
    let (a, b, sign) = if t0 <= t1 {
        (t0, t1, 1.)
    } else {
        (t1, t0, -1.)
    };
    let mid = (a + b) * 0.5;
    let coarse = cubic_arc_gl5(p, a, b);
    let fine = cubic_arc_gl5(p, a, mid) + cubic_arc_gl5(p, mid, b);
    if !coarse.is_finite() || !fine.is_finite() {
        return Ok(None);
    }
    // 5-point Gauss-Legendre is order 10, so halving reduces error by ~2^10 = 1024.
    // Requiring |fine - coarse| <= tol * 256 bounds the error of `fine` by ~tol / 4.
    let threshold = (tol * 256.).max(64. * f64::EPSILON * fine.abs().max(1e-12));
    if (fine - coarse).abs() <= threshold {
        return Ok(Some(sign * fine));
    }
    if depth >= 6 {
        return Ok(None);
    }
    let Some(left) = adaptive_gl5(p, a, mid, tol * 0.5, depth + 1, work)? else {
        return Ok(None);
    };
    let Some(right) = adaptive_gl5(p, mid, b, tol * 0.5, depth + 1, work)? else {
        return Ok(None);
    };
    Ok(Some(sign * (left + right)))
}

fn push_cubic_spine_segs(
    p: [Point; 4],
    s0: f64,
    s1: f64,
    depth: u32,
    segs: &mut Vec<SpineSeg>,
    work: &mut usize,
) -> Result<(), String> {
    tick(work)?;
    let jet = guide_jet(p, 0., 1.);
    if (jet.kappa.is_bounded() && jet.kappa_sss.is_bounded()) || depth >= 8 || s1 - s0 <= 1e-9 {
        // Near a retracted cubic handle (p[0] == p[1] or p[2] == p[3]) the
        // parametric speed vanishes at one endpoint so interval curvature is
        // unbounded even when the microscopic stub is geometrically straight.
        // Promote a straight stub whose tangent variation and chord-polygon gap
        // sit well inside FIT_ERROR to an exact line piece.
        let mut piece = Piece::Cubic { p };
        let mut final_jet = jet;
        if !jet.kappa.is_bounded() {
            let chord = super::distance(p[0], p[3]);
            let poly = super::distance(p[0], p[1])
                + super::distance(p[1], p[2])
                + super::distance(p[2], p[3]);
            let f0 = frame_at_parameter(Piece::Cubic { p }, 0.);
            let f1 = frame_at_parameter(Piece::Cubic { p }, 1.);
            let turn = turn_angle(f0.tangent, f1.tangent).abs();
            if poly - chord <= 1e-11 * chord.max(1.) && turn <= 1e-4 {
                piece = Piece::Line { a: p[0], b: p[3] };
                final_jet = line_jet(p[0], p[3]);
            }
        }
        segs.push(SpineSeg {
            piece,
            s0,
            s1,
            jet: final_jet,
            s_tol: ARC_ERROR / 64.,
            bounds_tol: ARC_ERROR / 64.,
            gl_total: None,
        });
        return Ok(());
    }
    let (left, right) = split_bezier(p, 0.5);
    let mut split_work = 0;
    let (l0, l1) = Curve(left)
        .bounds(ARC_ERROR, 0, &mut split_work)
        .unwrap_or((0., 1.));
    let (r0, r1) = Curve(right)
        .bounds(ARC_ERROR, 0, &mut split_work)
        .unwrap_or((0., 1.));
    *work += split_work.min(WORK_LIMIT);
    tick(work)?;
    let left_share = (l0 + l1).max(0.);
    let right_share = (r0 + r1).max(0.);
    let total = (left_share + right_share).max(1e-15);
    let mid = s0 + (s1 - s0) * (left_share / total);
    push_cubic_spine_segs(left, s0, mid, depth + 1, segs, work)?;
    push_cubic_spine_segs(right, mid, s1, depth + 1, segs, work)
}

fn expand_track(track: &Track, work: &mut usize) -> Result<Vec<SpineSeg>, String> {
    let mut segs = Vec::new();
    for (index, segment) in track.segments.iter().enumerate() {
        tick(work)?;
        let s0 = track.ends[index];
        let s1 = track.ends[index + 1];
        match *segment {
            Segment::Line(a, b) => segs.push(SpineSeg {
                piece: Piece::Line { a, b },
                s0,
                s1,
                jet: line_jet(a, b),
                s_tol: ARC_ERROR / 64.,
                bounds_tol: ARC_ERROR / 64.,
                gl_total: None,
            }),
            Segment::Cubic(curve, _, _) => {
                let scale = curve
                    .0
                    .iter()
                    .fold(0_f64, |m, p| m.max(p.x.abs()).max(p.y.abs()))
                    .max(1.);
                let threshold = 1e-8 * scale;
                if possible_cusp(curve.0, threshold)
                    && let (t, speed) = min_interior_speed(curve.0)
                    && (0.02..0.98).contains(&t)
                    && speed < threshold
                {
                    let (left, right) = split_bezier(curve.0, t);
                    let mut left_work = 0;
                    let (l0, l1) = Curve(left)
                        .bounds(ARC_ERROR, 0, &mut left_work)
                        .unwrap_or((0., 1.));
                    let (r0, r1) = Curve(right)
                        .bounds(ARC_ERROR, 0, &mut left_work)
                        .unwrap_or((0., 1.));
                    *work += left_work.min(WORK_LIMIT);
                    tick(work)?;
                    let left_share = (l0 + l1).max(0.);
                    let right_share = (r0 + r1).max(0.);
                    let total = (left_share + right_share).max(1e-15);
                    let mid = s0 + (s1 - s0) * (left_share / total);
                    push_cubic_spine_segs(left, s0, mid, 0, &mut segs, work)?;
                    push_cubic_spine_segs(right, mid, s1, 0, &mut segs, work)?;
                } else {
                    push_cubic_spine_segs(curve.0, s0, s1, 0, &mut segs, work)?;
                }
            }
        }
    }
    Ok(segs)
}

fn turn_angle(incoming: Point, outgoing: Point) -> f64 {
    let cross = incoming.cross(outgoing);
    let dot = incoming.dot(outgoing);
    if cross.abs() <= 1e-12 && dot < 0. {
        std::f64::consts::PI
    } else {
        cross.atan2(dot)
    }
}

impl Mapper {
    #[allow(clippy::too_many_arguments)]
    fn new(
        track: &Track,
        xmin: f64,
        xmax: f64,
        ymin: f64,
        ymax: f64,
        width: f64,
        profile: &[WidthPoint],
        work: &mut usize,
    ) -> Result<Self, String> {
        let mut segs = expand_track(track, work)?;
        let x_span = xmax - xmin;
        let sx = track.length / x_span;
        let sy = width / (ymax - ymin);
        let max_scale = if profile.is_empty() {
            1.
        } else {
            profile
                .iter()
                .map(|p| p.left.max(p.right))
                .fold(1., f64::max)
        };
        let max_h = width * 0.5 * max_scale;
        for seg in &mut segs {
            if let Piece::Cubic { p } = seg.piece {
                let kappa_max = if seg.jet.kappa.is_bounded() {
                    seg.jet.kappa.abs_max().min(1e8)
                } else {
                    1e6
                };
                let sensitivity = 1. + kappa_max * max_h;
                let coord_scale = p
                    .iter()
                    .fold(1_f64, |m, q| m.max(q.x.abs()).max(q.y.abs()));
                let ulp_floor = 64. * f64::EPSILON * coord_scale;
                let s_tol = (ARC_ERROR / 64. / sensitivity).max(ulp_floor);
                let bounds_tol = (s_tol / 8.).max(ulp_floor);
                seg.s_tol = s_tol;
                seg.bounds_tol = bounds_tol;
                if seg.jet.kappa.is_bounded()
                    && let Some(total) = adaptive_gl5(p, 0., 1., s_tol * 0.25, 0, work)?
                {
                    let lo_tot = super::distance(p[0], p[3]);
                    let hi_tot = super::distance(p[0], p[1])
                        + super::distance(p[1], p[2])
                        + super::distance(p[2], p[3]);
                    if total > 0. && total >= lo_tot - s_tol && total <= hi_tot + s_tol {
                        seg.gl_total = Some(total);
                    }
                }
            }
        }
        let mut corners = Vec::new();
        let mut curvature_knots = Vec::new();
        for index in 0..segs.len().saturating_sub(1) {
            tick(work)?;
            let f_in = frame_at_parameter(segs[index].piece, 1.);
            let f_out = frame_at_parameter(segs[index + 1].piece, 0.);
            let incoming = f_in.tangent;
            let outgoing = f_out.tangent;
            let theta = turn_angle(incoming, outgoing);
            let s = segs[index].s1;
            if max_h * theta.abs() > FIT_ERROR * 0.25 {
                corners.push(Corner {
                    s,
                    x: xmin + s / sx,
                    point: segs[index].piece.end(false),
                    normal_in: Point::new(-incoming.y, incoming.x),
                    normal_out: Point::new(-outgoing.y, outgoing.x),
                    theta,
                });
            } else {
                let k_diff = (f_in.kappa - f_out.kappa).abs();
                let k_scale = f_in.kappa.abs().max(f_out.kappa.abs());
                // Only split on genuine G1-not-G2 curvature jumps (not tiny
                // floating-point rounding across internal Curve::split midpoints).
                if !f_in.kappa.is_finite()
                    || !f_out.kappa.is_finite()
                    || (k_diff * max_h > 0.1 && k_diff > 1e-3 * k_scale)
                {
                    curvature_knots.push(xmin + s / sx);
                }
            }
        }
        let profile_knots = profile
            .iter()
            .map(|knot| xmin + knot.position * x_span)
            .collect();
        Ok(Self {
            lengths: vec![std::cell::Cell::new(None); 2048].into_boxed_slice(),
            segs,
            corners,
            curvature_knots,
            profile: profile.to_vec(),
            profile_knots,
            closed: track.closed,
            width,
            x_span,
            xmin,
            sx,
            yc: (ymin + ymax) * 0.5,
            sy,
            length: track.length,
            samples: std::array::from_fn(|_| std::cell::Cell::new(None)),
        })
    }

    fn s_of(&self, x: f64) -> f64 {
        ((x - self.xmin) * self.sx).clamp(0., self.length)
    }
    fn t_of(&self, x: f64) -> f64 {
        ((x - self.xmin) / self.x_span).clamp(0., 1.)
    }
    /// Linear segment `(l_base, r_base, l_slope, r_slope)` such that on the
    /// active profile interval `left(t) = l_base + l_slope * t`.
    fn profile_segment(&self, t: f64, low_side: bool) -> (f64, f64, f64, f64) {
        let ps = &self.profile;
        if ps.is_empty() {
            return (1., 1., 0., 0.);
        }
        let mut i = ps.partition_point(|p| p.position <= t);
        if low_side && i > 0 && (ps[i - 1].position - t).abs() <= 1e-9 {
            i -= 1;
        }
        let first = ps[0];
        let last = ps[ps.len() - 1];
        let (a, b) = if i == 0 {
            if !self.closed {
                return (first.left, first.right, 0., 0.);
            }
            (
                WidthPoint {
                    position: last.position - 1.,
                    ..last
                },
                first,
            )
        } else if i >= ps.len() {
            if !self.closed {
                return (last.left, last.right, 0., 0.);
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
        let span = b.position - a.position;
        if span <= 1e-12 {
            return (a.left, a.right, 0., 0.);
        }
        let l_slope = (b.left - a.left) / span;
        let r_slope = (b.right - a.right) / span;
        (
            a.left - l_slope * a.position,
            a.right - r_slope * a.position,
            l_slope,
            r_slope,
        )
    }
    fn h_at(&self, x: f64, y: f64, low_side: bool) -> f64 {
        let base = (y - self.yc) * self.sy;
        if self.profile.is_empty() {
            return base;
        }
        let t = self.t_of(x);
        let (l0, r0, ls, rs) = self.profile_segment(t, low_side);
        let left = l0 + ls * t;
        let right = r0 + rs * t;
        (left - right) * 0.25 * self.width + (left + right) * 0.5 * base
    }
    fn dh_at(&self, x: f64, y: f64, dx: f64, dy: f64, low_side: bool) -> f64 {
        if self.profile.is_empty() {
            return self.sy * dy;
        }
        let t = self.t_of(x);
        let (l0, r0, ls, rs) = self.profile_segment(t, low_side);
        let left = l0 + ls * t;
        let right = r0 + rs * t;
        let base = (y - self.yc) * self.sy;
        let dt = dx / self.x_span;
        ((ls - rs) * 0.25 * self.width + (ls + rs) * 0.5 * base) * dt
            + (left + right) * 0.5 * self.sy * dy
    }

    fn segment_index(&self, s: f64) -> usize {
        self.segs
            .partition_point(|seg| seg.s1 + 1e-12 < s)
            .min(self.segs.len() - 1)
    }

    fn overlapping_range(&self, s0: f64, s1: f64) -> (usize, usize) {
        let eps = if s1 - s0 > 1e-9 { 1e-12 } else { -1e-9 };
        let first = self.segs.partition_point(|seg| seg.s1 <= s0 + eps);
        let rest = &self.segs[first..];
        let count = rest.partition_point(|seg| seg.s0 < s1 - eps);
        if count == 0 && !rest.is_empty() {
            (first, first + 1)
        } else {
            (first, first + count)
        }
    }

    // The certified arc intervals partition the guide in source order.
    // Bound each query to segments with interior overlap so a G1 curvature
    // knot does not pull an adjacent segment's curvature bound across the join.
    fn overlapping(&self, s0: f64, s1: f64) -> &[SpineSeg] {
        let (first, end) = self.overlapping_range(s0, s1);
        &self.segs[first..end]
    }

    fn frame_on(&self, index: usize, s: f64, work: &mut usize) -> Result<Frame, String> {
        tick(work)?;
        let seg = &self.segs[index];
        let span = (seg.s1 - seg.s0).max(0.);
        let local = (s - seg.s0).clamp(0., span);
        match seg.piece {
            Piece::Line { a, b } => {
                let tangent = if span > 0. {
                    (b - a) * (1. / (b - a).length())
                } else {
                    Point::new(1., 0.)
                };
                Ok(Frame {
                    point: if span > 0. { a + tangent * local } else { a },
                    tangent,
                    normal: Point::new(-tangent.y, tangent.x),
                    kappa: 0.,
                    kappa_s: 0.,
                })
            }
            Piece::Cubic { p } => {
                let t = if span <= 1e-15 || local <= 0. {
                    0.
                } else if local >= span {
                    1.
                } else {
                    self.parameter_at(index, p, local, span, work)?
                };
                Ok(frame_at_parameter(Piece::Cubic { p }, t))
            }
        }
    }

    fn interval_length(
        &self,
        segment: usize,
        path: u64,
        curve: Curve,
        tol: f64,
        work: &mut usize,
    ) -> Result<(f64, f64), String> {
        // Per-mapper memoization is strictly deterministic for this single
        // brush evaluation. Charge one work unit per cache hit instead of
        // re-charging the cold subdivision tree cost.
        let key = (segment as u64).wrapping_mul(0x9e3779b97f4a7c15) ^ path;
        let slot = &self.lengths[(key.wrapping_mul(0x517cc1b727220a95) >> 53) as usize];
        if let Some(hit) = slot.get()
            && hit.segment == segment
            && hit.path == path
        {
            tick(work)?;
            return Ok(hit.bounds);
        }
        let bounds = curve.bounds(tol, 0, work)?;
        slot.set(Some(LengthEntry {
            segment,
            path,
            bounds,
        }));
        Ok(bounds)
    }

    /// Parameter whose certified arc length is `distance`, bracketed inside the
    /// segment's curvature-scaled inverse-length budget.
    fn parameter_at(
        &self,
        index: usize,
        p: [Point; 4],
        local: f64,
        span: f64,
        work: &mut usize,
    ) -> Result<f64, String> {
        if local <= 0. {
            return Ok(0.);
        }
        let seg = &self.segs[index];
        let s_tol = seg.s_tol;
        let bounds_tol = seg.bounds_tol;
        // On smooth segments with pre-verified adaptive GL5 total arc length,
        // safeguarded Newton updating the arc length incrementally via
        // adaptive_gl5(prev_t, t) converges to well below `s_tol` in 2-4 steps.
        // Fall back to certified dyadic bisection whenever quadrature fails.
        if let Some(total_f) = seg.gl_total {
            let target = if span > 0. {
                local * (total_f / span)
            } else {
                local
            };
            if target <= 0. {
                return Ok(0.);
            }
            if target >= total_f {
                return Ok(1.);
            }
            let mut lo_t = 0.;
            let mut hi_t = 1.;
            let mut t = (target / total_f).clamp(0., 1.);
            let mut prev_t = 0.;
            let mut s_acc = 0.;
            let mut prev_abs_err = f64::INFINITY;
            for _ in 0..16 {
                let Some(delta_s) = adaptive_gl5(p, prev_t, t, s_tol * 0.25, 0, work)? else {
                    break;
                };
                s_acc += delta_s;
                prev_t = t;
                let err = target - s_acc;
                let abs_err = err.abs();
                if abs_err <= s_tol * 0.5 {
                    let (left, _) = split_bezier(p, t);
                    let l_lo = super::distance(left[0], left[3]);
                    let l_hi = super::distance(left[0], left[1])
                        + super::distance(left[1], left[2])
                        + super::distance(left[2], left[3]);
                    if s_acc >= l_lo - s_tol && s_acc <= l_hi + s_tol {
                        return Ok(t);
                    }
                    break;
                }
                if err < 0. {
                    hi_t = t;
                } else {
                    lo_t = t;
                }
                if hi_t - lo_t <= 2. * f64::EPSILON * (1. + t.abs()) {
                    return Ok((lo_t + hi_t) * 0.5);
                }
                let speed = super::vector_length(cubic_at(p, t).1);
                let newton = if speed > 1e-12 {
                    t + err / speed
                } else {
                    f64::NAN
                };
                if newton.is_finite()
                    && newton > lo_t
                    && newton < hi_t
                    && abs_err < prev_abs_err * 0.5
                {
                    t = newton;
                } else {
                    t = (lo_t + hi_t) * 0.5;
                }
                prev_abs_err = abs_err;
            }
        }
        let curve = Curve(p);
        let mut path = 1u64;
        let (total_lo, total_hi) = self.interval_length(index, path, curve, bounds_tol, work)?;
        let total = (total_lo + total_hi) * 0.5;
        if total <= 0. {
            return Ok(0.);
        }
        // Normalize `local` against this leaf's refined arc length so `t(local)`
        // meets `t = 1` continuously at `local == span` without a `(h - l)/2`
        // boundary jump that high `|kappa * h|` amplifies beyond `FIT_ERROR`.
        let mut distance = if span > 0. {
            local * (total / span)
        } else {
            local
        };
        if distance <= 0. {
            return Ok(0.);
        }
        if distance >= total_hi {
            return Ok(1.);
        }
        let mut interval = curve;
        let mut start = 0.;
        let mut end = 1.;
        for _ in 0..52 {
            tick(work)?;
            let (_, hi) = self.interval_length(index, path, interval, bounds_tol, work)?;
            let mid = (start + end) * 0.5;
            if hi <= s_tol || mid == start || mid == end {
                return Ok(mid);
            }
            if distance <= 0. {
                return Ok(start);
            }
            if distance >= hi {
                return Ok(end);
            }
            let (left, right) = interval.split();
            path <<= 1;
            let (left_lo, left_hi) = self.interval_length(index, path, left, bounds_tol, work)?;
            if distance < left_lo {
                interval = left;
                end = mid;
            } else if distance > left_hi {
                path |= 1;
                interval = right;
                start = mid;
                distance -= (left_lo + left_hi) * 0.5;
            } else {
                return Ok(mid);
            }
        }
        Ok((start + end) * 0.5)
    }

    fn frame(&self, s: f64, incoming: bool, work: &mut usize) -> Result<Frame, String> {
        let s = s.clamp(0., self.length);
        if let Some(corner) = self
            .corners
            .iter()
            .find(|corner| (corner.s - s).abs() <= 1e-9)
        {
            let tangent = if incoming {
                Point::new(corner.normal_in.y, -corner.normal_in.x)
            } else {
                Point::new(corner.normal_out.y, -corner.normal_out.x)
            };
            let normal = if incoming {
                corner.normal_in
            } else {
                corner.normal_out
            };
            return Ok(Frame {
                point: corner.point,
                tangent,
                normal,
                kappa: 0.,
                kappa_s: 0.,
            });
        }
        let mut index = self.segment_index(s);
        if incoming && (s - self.segs[index].s0).abs() <= 1e-9 && index > 0 {
            index -= 1;
        } else if !incoming
            && (self.segs[index].s1 - s).abs() <= 1e-9
            && index + 1 < self.segs.len()
        {
            index += 1;
        }
        // Fitting asks for the same endpoints when evaluating points, tangents
        // and adjacent subcurves. Resolve corner sidedness first, then reuse
        // only an exact match on this mapper and its selected guide segment.
        // Per-mapper cache hits are deterministic and charge one work unit.
        let distance = s.to_bits();
        let slot = &self.samples[(distance.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 58) as usize];
        if let Some(hit) = slot.get()
            && hit.segment == index
            && hit.distance == distance
        {
            tick(work)?;
            return Ok(hit.frame);
        }
        let frame = self.frame_on(index, s, work)?;
        slot.set(Some(FrameSample {
            segment: index,
            distance,
            frame,
        }));
        Ok(frame)
    }

    fn map_point(&self, x: f64, y: f64, incoming: bool, work: &mut usize) -> Result<Point, String> {
        let frame = self.frame(self.s_of(x), incoming, work)?;
        Ok(frame.point + frame.normal * self.h_at(x, y, false))
    }
    // Position and tangent refer to the same one-sided guide sample. Project
    // it once. Width interpolation still uses distinct sides at profile knots.
    fn map_endpoint(
        &self,
        p: Point,
        derivative: Point,
        incoming: bool,
        low_side: bool,
        work: &mut usize,
    ) -> Result<(Point, Point), String> {
        let frame = self.frame(self.s_of(p.x), incoming, work)?;
        if !frame.kappa.is_finite() || !frame.kappa_s.is_finite() {
            return Err("Vector brush stretch precision budget exceeded".into());
        }
        let height = self.h_at(p.x, p.y, false);
        let side_height = if low_side {
            self.h_at(p.x, p.y, true)
        } else {
            height
        };
        let ds = self.sx * derivative.x;
        let dh = self.dh_at(p.x, p.y, derivative.x, derivative.y, low_side);
        Ok((
            frame.point + frame.normal * height,
            frame.tangent * ((1. - frame.kappa * side_height) * ds) + frame.normal * dh,
        ))
    }

    fn straight_affine(&self, s0: f64, s1: f64) -> Option<(Point, Point, f64)> {
        if !self.profile.is_empty() {
            return None;
        }
        if s1 < s0 {
            return self.straight_affine(s1, s0);
        }
        let mut tangent = None;
        for seg in self.overlapping(s0, s1) {
            let Piece::Line { a, b } = seg.piece else {
                return None;
            };
            let direction = b - a;
            let length = direction.length();
            if length <= 1e-15 {
                continue;
            }
            let unit = direction * (1. / length);
            if let Some(previous) = tangent {
                if (unit - previous).length() > 1e-12 {
                    return None;
                }
            } else {
                tangent = Some(unit);
            }
        }
        if self
            .corners
            .iter()
            .any(|corner| corner.s > s0 + 1e-9 && corner.s < s1 - 1e-9)
        {
            return None;
        }
        let tangent = tangent?;
        let origin = self.segs.get(self.segment_index(s0))?;
        if s0 > origin.s1 + 1e-12 {
            return None;
        }
        let Piece::Line { a, b } = origin.piece else {
            return None;
        };
        let span = (b - a).length().max(1e-15);
        let local = (s0 - origin.s0).clamp(0., origin.s1 - origin.s0);
        let point = a + (b - a) * (local / span);
        Some((point, tangent, s0))
    }

    fn map_affine_point(
        &self,
        origin: Point,
        tangent: Point,
        s_origin: f64,
        x: f64,
        y: f64,
    ) -> Point {
        let normal = Point::new(-tangent.y, tangent.x);
        origin + tangent * (self.s_of(x) - s_origin) + normal * self.h_at(x, y, false)
    }

    fn modulated_hx(&self, x0: f64, x1: f64, sx: &[Iv; 5], hx: [Iv; 5]) -> [Iv; 5] {
        if self.profile.is_empty() {
            return hx;
        }
        let xm = (x0 + x1) * 0.5;
        let tm = self.t_of(xm);
        let (l0, r0, ls, rs) = self.profile_segment(tm, false);
        let m0 = (l0 + r0) * 0.5;
        let ms = ((ls + rs) * 0.5) / self.length.max(1e-15);
        let c0 = (l0 - r0) * 0.25 * self.width;
        let cs = ((ls - rs) * 0.25 * self.width) / self.length.max(1e-15);
        let s_iv = Iv::new(self.s_of(x0), self.s_of(x1));
        let m_jet = [
            Iv::pt(m0).add(s_iv.scale(ms)),
            sx[1].scale(ms),
            sx[2].scale(ms),
            sx[3].scale(ms),
            sx[4].scale(ms),
        ];
        let c_jet = [
            Iv::pt(c0).add(s_iv.scale(cs)),
            sx[1].scale(cs),
            sx[2].scale(cs),
            sx[3].scale(cs),
            sx[4].scale(cs),
        ];
        let prod = mul_derivs::<5>(&m_jet, &hx);
        std::array::from_fn(|k| c_jet[k].add(prod[k]))
    }

    fn fourth_bound(
        &self,
        kind: Src,
        u0: f64,
        u1: f64,
        x0: f64,
        x1: f64,
        work: &mut usize,
    ) -> Result<f64, String> {
        let (x_lo, x_hi) = (x0.min(x1), x0.max(x1));
        let s0 = self.s_of(x_lo);
        let s1 = self.s_of(x_hi);
        if self
            .corners
            .iter()
            .any(|corner| corner.s > s0 + 1e-9 && corner.s < s1 - 1e-9)
            || self
                .curvature_knots
                .iter()
                .any(|&kx| kx > x_lo + 1e-8 && kx < x_hi - 1e-8)
            || self
                .profile_knots
                .iter()
                .any(|&kx| kx > x_lo + 1e-8 && kx < x_hi - 1e-8)
        {
            return Ok(f64::INFINITY);
        }
        // The source interval and pressure profile are invariant over every
        // intersecting guide piece. Only the guide derivatives differ.
        let (sx, hx_raw) = kind.derivative_ranges(u0, u1, self.sx, self.sy, self.yc);
        let hx = self.modulated_hx(x0, x1, &sx, hx_raw);
        let mut bound = 0_f64;
        let span4 = (u1 - u0).powi(4);
        let (first, end) = self.overlapping_range(s0, s1);
        for seg in &self.segs[first..end] {
            bound = bound.max(Self::fourth_on_jet(seg.jet, &sx, &hx));
            // The maximum cannot decrease. Once subdivision is required,
            // later pieces cannot make the current interval admissible.
            if bound * span4 / 384. > FIT_ERROR {
                break;
            }
        }
        // When a single cubic guide segment rejects only because its whole-[0,1]
        // interval jet wrapped high-order derivatives, re-evaluate `guide_jet`
        // over the tightened parameter sub-interval [t0, t1] (rigorously padded)
        // to avoid excessive Hermite over-splitting on high-curvature guides.
        if end == first + 1 && bound * span4 / 384. > FIT_ERROR {
            let seg = &self.segs[first];
            let seg_span = seg.s1 - seg.s0;
            if let Piece::Cubic { p } = seg.piece
                && seg_span > 1e-15
                && (s1 - s0) < seg_span * 0.75
            {
                let l0 = (s0 - seg.s0).clamp(0., seg_span);
                let l1 = (s1 - seg.s0).clamp(0., seg_span);
                let t0 = if l0 <= 0. {
                    0.
                } else {
                    self.parameter_at(first, p, l0, seg_span, work)?
                };
                let t1 = if l1 >= seg_span {
                    1.
                } else {
                    self.parameter_at(first, p, l1, seg_span, work)?
                };
                let pad = ((t1 - t0) * 1e-3).max(1e-6);
                let lo = (t0.min(t1) - pad).clamp(0., 1.);
                let hi = (t0.max(t1) + pad).clamp(lo, 1.);
                if hi - lo < 0.9 {
                    let tight = guide_jet(p, lo, hi);
                    bound = Self::fourth_on_jet(tight, &sx, &hx);
                }
            }
        }
        Ok(bound)
    }

    fn fourth_on_jet(jet: GuideJet, sx: &[Iv; 5], hx: &[Iv; 5]) -> f64 {
        let kappa = jet.kappa;
        let ks = jet.kappa_s;
        let kss = jet.kappa_ss;
        let ksss = jet.kappa_sss;
        let tangent = jet.tangent;
        let normal = jet.normal;
        let k2 = kappa.sqr();
        let p_s = [
            Iv2::new(Iv::zero(), Iv::zero()),
            tangent,
            normal.scale(kappa),
            normal.scale(ks).sub(tangent.scale(k2)),
            normal
                .scale(kss.sub(kappa.mul(k2)))
                .sub(tangent.scale(kappa.mul(ks).scale(3.))),
        ];
        let n_s = [
            normal,
            tangent.scale(kappa.scale(-1.)),
            tangent.scale(ks.scale(-1.)).sub(normal.scale(k2)),
            tangent
                .scale(kappa.mul(k2).sub(kss))
                .sub(normal.scale(kappa.mul(ks).scale(3.))),
            tangent.scale(kappa.sqr().mul(ks).scale(6.).sub(ksss)).add(
                normal.scale(
                    kappa
                        .sqr()
                        .sqr()
                        .sub(kappa.mul(kss).scale(4.))
                        .sub(ks.sqr().scale(3.)),
                ),
            ),
        ];
        let p_u = chain4(&p_s, sx);
        let bend = product4(&compose_all(&n_s, sx), hx);
        p_u.add(bend).hypot_upper()
    }
}

fn compose_all(f: &[Iv2; 5], s: &[Iv; 5]) -> [Iv2; 5] {
    let s1 = s[1];
    let s2 = s[2];
    let s3 = s[3];
    let s4 = s[4];
    [
        f[0],
        f[1].scale(s1),
        f[2].scale(s1.sqr()).add(f[1].scale(s2)),
        f[3].scale(s1.mul(s1.sqr()))
            .add(f[2].scale(s1.mul(s2).scale(3.)))
            .add(f[1].scale(s3)),
        f[4].scale(s1.sqr().sqr())
            .add(f[3].scale(s1.sqr().mul(s2).scale(6.)))
            .add(f[2].scale(s2.sqr().scale(3.).add(s1.mul(s3).scale(4.))))
            .add(f[1].scale(s4)),
    ]
}

#[derive(Clone, Copy)]
enum Src {
    Line { a: Point, b: Point },
    Cubic { p: [Point; 4] },
}
impl Src {
    fn at(self, u: f64) -> (Point, Point) {
        match self {
            Self::Line { a, b } => (a.lerp(b, u), b - a),
            Self::Cubic { p } => {
                let (point, d1, _, _) = cubic_at(p, u);
                (point, d1)
            }
        }
    }
    fn x_range(self, u0: f64, u1: f64) -> (f64, f64) {
        match self {
            Self::Line { a, b } => {
                let x0 = a.lerp(b, u0).x;
                let x1 = a.lerp(b, u1).x;
                (x0.min(x1), x0.max(x1))
            }
            Self::Cubic { p } => {
                let sub = sub_bezier(p, u0, u1);
                let xs = [sub[0].x, sub[1].x, sub[2].x, sub[3].x];
                let power = bernstein_to_power(xs);
                let mut lo = f64::INFINITY.min(xs[0]).min(xs[3]);
                let mut hi = f64::NEG_INFINITY.max(xs[0]).max(xs[3]);
                let derivative = [power[1], 2. * power[2], 3. * power[3]];
                for t in quadratic_roots(derivative[2], derivative[1], derivative[0])
                    .into_iter()
                    .flatten()
                {
                    if (0. ..=1.).contains(&t) {
                        let v = poly_eval(&power, t);
                        lo = lo.min(v);
                        hi = hi.max(v);
                    }
                }
                (lo, hi)
            }
        }
    }
    fn derivative_ranges(self, u0: f64, u1: f64, sx: f64, sy: f64, yc: f64) -> ([Iv; 5], [Iv; 5]) {
        match self {
            Self::Line { a, b } => {
                let p0 = a.lerp(b, u0);
                let p1 = a.lerp(b, u1);
                let d = b - a;
                let h0 = Iv::new((p0.y - yc) * sy, (p1.y - yc) * sy);
                (
                    [
                        Iv::zero(),
                        Iv::pt(d.x * sx),
                        Iv::zero(),
                        Iv::zero(),
                        Iv::zero(),
                    ],
                    [h0, Iv::pt(d.y * sy), Iv::zero(), Iv::zero(), Iv::zero()],
                )
            }
            Self::Cubic { p } => {
                let sub = sub_bezier(p, u0, u1);
                let xs = bernstein_to_power([sub[0].x, sub[1].x, sub[2].x, sub[3].x]);
                let ys = bernstein_to_power([sub[0].y, sub[1].y, sub[2].y, sub[3].y]);
                let x_ranges = deriv_ranges(&xs, 0., 1.);
                let y_ranges = deriv_ranges(&ys, 0., 1.);
                // Subcurve parameter v in [0,1] corresponds to u in [u0,u1], v=(u-u0)/du.
                // Derivatives above were taken wrt v. Convert to u by the chain du factor.
                let du = (u1 - u0).max(1e-15);
                let mut s = [Iv::zero(); 5];
                let mut h = [Iv::zero(); 5];
                for k in 0..5 {
                    let scale = du.powi(-(k as i32));
                    s[k] = x_ranges[k].scale(sx * scale);
                    h[k] = y_ranges[k].scale(sy * scale);
                }
                h[0] = y_ranges[0].sub(Iv::pt(yc)).scale(sy);
                (s, h)
            }
        }
    }
    fn roots_at_x(self, x: f64) -> Vec<f64> {
        match self {
            Self::Line { a, b } => {
                let dx = b.x - a.x;
                if dx.abs() <= 1e-15 {
                    return Vec::new();
                }
                let t = (x - a.x) / dx;
                if (1e-10..1. - 1e-10).contains(&t) {
                    vec![t]
                } else {
                    Vec::new()
                }
            }
            Self::Cubic { p } => {
                let mut power = bernstein_to_power([p[0].x, p[1].x, p[2].x, p[3].x]);
                power[0] -= x;
                cubic_roots_unit(power[3], power[2], power[1], power[0])
            }
        }
    }
}

fn bernstein_to_power(c: [f64; 4]) -> [f64; 4] {
    [
        c[0],
        -3. * c[0] + 3. * c[1],
        3. * c[0] - 6. * c[1] + 3. * c[2],
        -c[0] + 3. * c[1] - 3. * c[2] + c[3],
    ]
}
fn quadratic_roots(a: f64, b: f64, c: f64) -> [Option<f64>; 2] {
    if !a.is_finite() || !b.is_finite() || !c.is_finite() {
        return [None, None];
    }
    if a.abs() < 1e-18 {
        return if b.abs() < 1e-18 {
            [None, None]
        } else {
            [Some(-c / b), None]
        };
    }
    let d = b * b - 4. * a * c;
    if d < 0. {
        return [None, None];
    }
    let q = -0.5 * (b + d.sqrt().copysign(b));
    if q == 0. {
        [Some(-b / (2. * a)), None]
    } else {
        [Some(q / a), Some(c / q)]
    }
}
fn cubic_roots_unit(a: f64, b: f64, c: f64, d: f64) -> Vec<f64> {
    let f = |t: f64| ((a * t + b) * t + c) * t + d;
    let mut knots = vec![0., 1.];
    for t in quadratic_roots(3. * a, 2. * b, c).into_iter().flatten() {
        if (0. ..=1.).contains(&t) {
            knots.push(t);
        }
    }
    knots.sort_by(f64::total_cmp);
    knots.dedup_by(|p, q| (*p - *q).abs() < 1e-12);
    let mut roots = Vec::new();
    for window in knots.windows(2) {
        let (mut lo, mut hi) = (window[0], window[1]);
        let (flo, fhi) = (f(lo), f(hi));
        if !flo.is_finite() || !fhi.is_finite() {
            continue;
        }
        if flo.abs() <= 1e-10 {
            roots.push(lo);
            continue;
        }
        if flo.signum() == fhi.signum() {
            continue;
        }
        for _ in 0..50 {
            let mid = (lo + hi) * 0.5;
            if f(lo).signum() == f(mid).signum() {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let root = (lo + hi) * 0.5;
        if (1e-10..1. - 1e-10).contains(&root) {
            roots.push(root);
        }
    }
    roots.sort_by(f64::total_cmp);
    roots.dedup_by(|p, q| (*p - *q).abs() < 1e-8);
    roots
}

fn push_command(out: &mut Vec<Command>, command: Command) -> Result<(), String> {
    if out.len() >= LIMIT {
        return Err("Vector brush stretch output budget exceeded".into());
    }
    if !command_finite(&command) {
        return Err("Vector brush stretch precision budget exceeded".into());
    }
    out.push(command);
    Ok(())
}
fn command_finite(command: &Command) -> bool {
    match *command {
        Command::Move(p) | Command::Line(p) => p.finite(),
        Command::Cubic(a, b, c) => a.finite() && b.finite() && c.finite(),
        Command::Quad(a, b) => a.finite() && b.finite(),
        Command::Arc {
            center,
            radius,
            start,
            sweep,
        } => center.finite() && radius.finite() && start.is_finite() && sweep.is_finite(),
        Command::Close => true,
        Command::SmoothCorner(_) => false,
    }
}

impl Mapper {
    fn emit_join(
        &self,
        corner: &Corner,
        y: f64,
        low_to_high: bool,
        out: &mut Vec<Command>,
    ) -> Result<(), String> {
        let h = self.h_at(corner.x, y, false);
        let radius = h.abs();
        if radius <= 1e-12 {
            return Ok(());
        }
        let (from, sweep) = if low_to_high {
            (corner.normal_in, corner.theta)
        } else {
            (corner.normal_out, -corner.theta)
        };
        let vector = from * h;
        push_command(
            out,
            Command::Arc {
                center: corner.point,
                radius: Point::new(radius, radius),
                start: vector.y.atan2(vector.x),
                sweep,
            },
        )
    }

    fn emit_span(
        &self,
        kind: Src,
        u0: f64,
        u1: f64,
        out: &mut Vec<Command>,
        work: &mut usize,
    ) -> Result<(), String> {
        self.fit(kind, u0, u1, 0, out, work)
    }

    fn fit(
        &self,
        kind: Src,
        u0: f64,
        u1: f64,
        depth: u32,
        out: &mut Vec<Command>,
        work: &mut usize,
    ) -> Result<(), String> {
        tick(work)?;
        let du = u1 - u0;
        if du <= 1e-12 {
            return Ok(());
        }
        let (x0, x1) = kind.x_range(u0, u1);
        let s0 = self.s_of(x0.min(x1));
        let s1 = self.s_of(x0.max(x1));
        if let Some((origin, tangent, s_origin)) = self.straight_affine(s0, s1) {
            return self.emit_exact_affine(kind, u0, u1, origin, tangent, s_origin, out);
        }
        let fourth = self.fourth_bound(kind, u0, u1, x0, x1, work)?;
        let hermite_error = fourth * du.powi(4) / 384.;
        if fourth.is_finite() && hermite_error <= FIT_ERROR {
            let start_incoming = self.corner_side_is_incoming(kind, u0, u1);
            let end_incoming = self.corner_side_is_incoming(kind, u1, u0);
            let (p0, d0_src) = kind.at(u0);
            let (p1, d1_src) = kind.at(u1);
            let start_low = p1.x < p0.x;
            let end_low = p0.x < p1.x;
            let (g0, d0) = self.map_endpoint(p0, d0_src, start_incoming, start_low, work)?;
            let (g1, d1) = self.map_endpoint(p1, d1_src, end_incoming, end_low, work)?;
            let c1 = g0 + d0 * (du / 3.);
            let c2 = g1 - d1 * (du / 3.);
            let mut samples_ok = c1.finite() && c2.finite();
            if samples_ok {
                for t in [0.25, 0.5, 0.75] {
                    let u = u0 + du * t;
                    let (p, _) = kind.at(u);
                    let mapped = self.map_point(p.x, p.y, false, work)?;
                    let on_cubic = cubic_at([g0, c1, c2, g1], t).0;
                    if super::distance(mapped, on_cubic) > FIT_ERROR {
                        samples_ok = false;
                        break;
                    }
                }
            }
            if samples_ok {
                return push_command(out, Command::Cubic(c1, c2, g1));
            }
        }
        // High-curvature bends on long guides can require small source-parameter
        // spans (below 1e-7) while still remaining far above f64 precision limits
        // and converging cleanly to FIT_ERROR within a few extra bisections.
        if depth >= 32 || du < 1e-11 {
            let speed = self.speed_bound(kind, u0, u1);
            let end_incoming = self.corner_side_is_incoming(kind, u1, u0);
            let (p1, _) = kind.at(u1);
            if speed.is_finite() && speed * du <= FIT_ERROR {
                let g1 = self.map_point(p1.x, p1.y, end_incoming, work)?;
                return push_command(out, Command::Line(g1));
            }
            // When interval bounds are infinite at an endpoint singularity (e.g.
            // retracted cubic handle) on a microscopic span, directly certify
            // that the chord [g0, g1] stays within FIT_ERROR.
            let start_incoming = self.corner_side_is_incoming(kind, u0, u1);
            let (p0, _) = kind.at(u0);
            let g0 = self.map_point(p0.x, p0.y, start_incoming, work)?;
            let g1 = self.map_point(p1.x, p1.y, end_incoming, work)?;
            if g0.finite() && g1.finite() && super::distance(g0, g1) <= FIT_ERROR {
                let mut chord_ok = true;
                for t in [0.25, 0.5, 0.75] {
                    let (p, _) = kind.at(u0 + du * t);
                    let mapped = self.map_point(p.x, p.y, false, work)?;
                    if !mapped.finite() || super::distance(mapped, g0.lerp(g1, t)) > FIT_ERROR {
                        chord_ok = false;
                        break;
                    }
                }
                if chord_ok {
                    return push_command(out, Command::Line(g1));
                }
            }
            return Err("Vector brush stretch precision budget exceeded".into());
        }
        let mid = (u0 + u1) * 0.5;
        self.fit(kind, u0, mid, depth + 1, out, work)?;
        self.fit(kind, mid, u1, depth + 1, out, work)
    }

    /// `true` when `u` sits on a corner or curvature knot and the span interior
    /// lies on the low-s side, so the limit uses the incoming segment/normal.
    /// The outgoing segment/normal is the other side.
    fn corner_side_is_incoming(&self, kind: Src, u: f64, toward: f64) -> bool {
        let (point, _) = kind.at(u);
        let knot_x = self
            .corners
            .iter()
            .find(|corner| (corner.x - point.x).abs() <= 1e-7)
            .map(|corner| corner.x)
            .or_else(|| {
                self.curvature_knots
                    .iter()
                    .copied()
                    .find(|&kx| (kx - point.x).abs() <= 1e-7)
            });
        let Some(knot_x) = knot_x else {
            return false;
        };
        let (other, _) = kind.at(toward);
        other.x < knot_x
    }

    fn speed_bound(&self, kind: Src, u0: f64, u1: f64) -> f64 {
        let (sx, hx_raw) = kind.derivative_ranges(u0, u1, self.sx, self.sy, self.yc);
        let (x0, x1) = kind.x_range(u0, u1);
        let hx = self.modulated_hx(x0, x1, &sx, hx_raw);
        let s0 = self.s_of(x0.min(x1));
        let s1 = self.s_of(x0.max(x1));
        let mut kappa = 0_f64;
        for seg in self.overlapping(s0, s1) {
            kappa = kappa.max(seg.jet.kappa.abs_max());
        }
        let h = hx[0].abs_max();
        (1. + kappa * h) * sx[1].abs_max() + hx[1].abs_max()
    }

    fn emit_exact_affine(
        &self,
        kind: Src,
        u0: f64,
        u1: f64,
        origin: Point,
        tangent: Point,
        s_origin: f64,
        out: &mut Vec<Command>,
    ) -> Result<(), String> {
        let map = |p: Point| self.map_affine_point(origin, tangent, s_origin, p.x, p.y);
        match kind {
            Src::Line { .. } => {
                let (_, end) = {
                    let (p, _) = kind.at(u1);
                    ((), map(p))
                };
                push_command(out, Command::Line(end))
            }
            Src::Cubic { p } => {
                let sub = sub_bezier(p, u0, u1);
                push_command(out, Command::Cubic(map(sub[1]), map(sub[2]), map(sub[3])))
            }
        }
    }

    fn map_edge(&self, kind: Src, out: &mut Vec<Command>, work: &mut usize) -> Result<(), String> {
        let mut splits = vec![0., 1.];
        for corner in &self.corners {
            splits.extend(kind.roots_at_x(corner.x));
        }
        for &knot in &self.curvature_knots {
            splits.extend(kind.roots_at_x(knot));
        }
        for &knot in &self.profile_knots {
            splits.extend(kind.roots_at_x(knot));
        }
        splits.retain(|t| t.is_finite());
        splits.sort_by(f64::total_cmp);
        splits.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
        for window in splits.windows(2) {
            let (u0, u1) = (window[0], window[1]);
            if u1 - u0 <= 1e-12 {
                continue;
            }
            self.emit_span(kind, u0, u1, out, work)?;
            if (u1 - 1.).abs() <= 1e-9 {
                continue;
            }
            let (left, _) = kind.at((u0 + u1) * 0.5);
            let (right_u0, right_u1) = {
                let next = splits
                    .iter()
                    .copied()
                    .find(|t| *t > u1 + 1e-12)
                    .unwrap_or(1.);
                (u1, next)
            };
            if right_u1 - right_u0 <= 1e-12 {
                continue;
            }
            let (right, _) = kind.at((right_u0 + right_u1) * 0.5);
            let (at, _) = kind.at(u1);
            if let Some(corner) = self
                .corners
                .iter()
                .find(|corner| (corner.x - at.x).abs() <= 1e-7)
            {
                let low_to_high = left.x < corner.x && right.x > corner.x;
                let high_to_low = left.x > corner.x && right.x < corner.x;
                if low_to_high || high_to_low {
                    self.emit_join(corner, at.y, low_to_high, out)?;
                }
            }
        }
        Ok(())
    }

    fn map_path(&self, source: &super::Path, work: &mut usize) -> Result<Vec<Command>, String> {
        let mut out = Vec::new();
        let mut pen = Point::new(0., 0.);
        let mut first = Point::new(0., 0.);
        let mut first_src = Point::new(0., 0.);
        let mut have = false;
        for command in &source.commands {
            tick(work)?;
            match *command {
                Command::Move(p) => {
                    let mapped = self.map_point(p.x, p.y, false, work)?;
                    push_command(&mut out, Command::Move(mapped))?;
                    pen = p;
                    first = mapped;
                    first_src = p;
                    have = true;
                }
                Command::Line(p) => {
                    self.map_edge(Src::Line { a: pen, b: p }, &mut out, work)?;
                    pen = p;
                }
                Command::Cubic(a, b, p) => {
                    self.map_edge(Src::Cubic { p: [pen, a, b, p] }, &mut out, work)?;
                    pen = p;
                }
                Command::Quad(control, p) => {
                    let a = pen.lerp(control, 2. / 3.);
                    let b = p.lerp(control, 2. / 3.);
                    self.map_edge(Src::Cubic { p: [pen, a, b, p] }, &mut out, work)?;
                    pen = p;
                }
                Command::Close => {
                    if have && (pen - first_src).length() > 1e-9 {
                        self.map_edge(
                            Src::Line {
                                a: pen,
                                b: first_src,
                            },
                            &mut out,
                            work,
                        )?;
                    }
                    if have {
                        if let (Some(last), true) =
                            (out.last().cloned(), (pen - first_src).length() <= 1e-9)
                        {
                            let end = match last {
                                Command::Move(p)
                                | Command::Line(p)
                                | Command::Cubic(_, _, p)
                                | Command::Quad(_, p) => p,
                                Command::Arc {
                                    center,
                                    radius,
                                    start,
                                    sweep,
                                } => {
                                    let angle = start + sweep;
                                    center
                                        + Point::new(radius.x * angle.cos(), radius.y * angle.sin())
                                }
                                Command::Close | Command::SmoothCorner(_) => first,
                            };
                            if (end - first).length() > 1e-8 && (end - first).length() <= FIT_ERROR
                            {
                                push_command(&mut out, Command::Line(first))?;
                            }
                        }
                    }
                    push_command(&mut out, Command::Close)?;
                    pen = first_src;
                }
                _ => return Err("Unsupported brush source command".into()),
            }
        }
        Ok(out)
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply(
    track: &Track,
    source: &super::Path,
    xmin: f64,
    xmax: f64,
    ymin: f64,
    ymax: f64,
    width: f64,
    profile: &[WidthPoint],
    work: &mut usize,
) -> Result<Vec<Command>, String> {
    let mapper = Mapper::new(track, xmin, xmax, ymin, ymax, width, profile, work)?;
    mapper.map_path(source, work)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subdivision_keeps_both_extrema_and_shared_endpoints() {
        // The two extrema are at +/- 1, away from the first split.
        let c = [0., -3., 0., 1.];
        for (a, b) in [(-2., 2.), (-1.57, 1.86), (-1e-7, 2e-7), (1., 1.)] {
            let r = poly_range(&c, a, b);
            assert!(r.is_bounded());
            for x in [a, b, (a + b) * 0.5, -1., 1.] {
                if (a..=b).contains(&x) {
                    let y = poly_eval(&c, x);
                    assert!(r.lo <= y && y <= r.hi);
                }
            }
        }
        assert!(!poly_range(&c, 2., 1.).is_bounded());
        assert!(!poly_range(&c, 0., f64::INFINITY).is_bounded());
    }

    #[test]
    fn derivative_roots_keep_degenerate_cases_and_stable_order() {
        assert_eq!(quadratic_roots(0., 0., 1.), [None, None]);
        assert_eq!(quadratic_roots(0., 2., -3.), [Some(1.5), None]);
        assert_eq!(quadratic_roots(1., 0., 0.), [Some(0.), None]);
        assert_eq!(quadratic_roots(1., 0., 1.), [None, None]);
        assert_eq!(quadratic_roots(1., -3., 2.), [Some(2.), Some(1.)]);
        assert_eq!(quadratic_roots(f64::NAN, 1., 2.), [None, None]);
    }

    #[test]
    fn signed_product_extrema_match_all_four_corners() {
        for lo in -3..=3 {
            for hi in lo..=3 {
                for start in -3..=3 {
                    for end in start..=3 {
                        let a = Iv::new(lo as f64, hi as f64);
                        let b = Iv::new(start as f64, end as f64);
                        let v = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi];
                        let product = a.mul(b);
                        assert_eq!(product.lo, v.into_iter().fold(f64::INFINITY, f64::min));
                        assert_eq!(product.hi, v.into_iter().fold(f64::NEG_INFINITY, f64::max));
                    }
                }
            }
        }
    }

    #[test]
    fn cusp_filter_keeps_turnarounds_and_stationary_controls() {
        let points = |xs: [f64; 4]| xs.map(|x| Point::new(x, 1.));
        assert!(!possible_cusp(points([0., 1., 2., 3.]), 1e-8));
        assert!(!possible_cusp(points([3., 2., 1., 0.]), 1e-8));
        assert!(possible_cusp(points([0., 1., 0., 1.]), 1e-8));
        assert!(possible_cusp(points([0., 0., 0., 1.]), 1e-8));
    }

    #[test]
    fn repeated_guide_samples_keep_frame_bits_and_charge_single_hit_work() {
        let path = crate::path::Path {
            commands: vec![
                Command::Move(Point::new(0., 0.)),
                Command::Cubic(
                    Point::new(15., 12.),
                    Point::new(75., 4.),
                    Point::new(100., 10.),
                ),
            ],
            ..Default::default()
        };
        let mut work = 0;
        let track = Track::new(&path, ARC_ERROR, &mut work).unwrap();
        let mapper = Mapper::new(&track, 0., 1., 0., 1., 12., &[], &mut work).unwrap();
        let s = track.length * 0.37;
        let index = mapper.segment_index(s);
        let mut cold_cost = 0;
        let expected = mapper.frame_on(index, s, &mut cold_cost).unwrap();
        assert!(cold_cost >= 2, "cold sample should do non-trivial work");
        let bits = |f: Frame| {
            [
                f.point.x,
                f.point.y,
                f.tangent.x,
                f.tangent.y,
                f.normal.x,
                f.normal.y,
                f.kappa,
                f.kappa_s,
            ]
            .map(f64::to_bits)
        };
        // First lookup populates the per-Mapper cache and pays full cold cost.
        let mut first_cost = 0;
        let first = mapper.frame(s, false, &mut first_cost).unwrap();
        assert_eq!(first_cost, cold_cost);
        assert_eq!(bits(first), bits(expected));
        // Subsequent lookups on the same Mapper reuse exact frame bits and
        // charge one work tick instead of re-charging cold arc-length work.
        let mut hit_cost = 0;
        let second = mapper.frame(s, false, &mut hit_cost).unwrap();
        assert_eq!(hit_cost, 1);
        assert_eq!(bits(second), bits(expected));
        // Cache hits still fail closed when WORK_LIMIT is exhausted.
        let mut at_limit = WORK_LIMIT - 1;
        assert!(mapper.frame(s, false, &mut at_limit).is_ok());
        assert_eq!(at_limit, WORK_LIMIT);
        let mut exhausted = WORK_LIMIT;
        assert!(mapper.frame(s, false, &mut exhausted).is_err());
        assert_eq!(exhausted, WORK_LIMIT + 1);
    }

    #[test]
    fn polynomial_endpoints_retain_fused_results() {
        for c in [
            [-0., -0., -0., -0.],
            [2.5, 1e-18, -2.5, f64::MIN_POSITIVE],
            [3., -1e15, 1e15, -2.],
        ] {
            for n in 0..=4 {
                for t in [-0., 0., 0.3, 1., -0.25] {
                    let original = c[..n].iter().rev().fold(0_f64, |y, &k| y.mul_add(t, k));
                    assert_eq!(poly_eval(&c[..n], t).to_bits(), original.to_bits());
                }
            }
        }
    }

    #[test]
    fn polynomial_range_encloses_a_parabola() {
        let range = poly_range(&[-1., 0., 1.], -2., 2.);
        assert!(range.lo <= -1. && range.hi >= 3.);
        assert!(range.lo > -1.1 && range.hi < 3.1);
    }

    #[test]
    fn line_guide_fourth_derivative_stays_inside_the_fit_budget() {
        let p = [
            Point::new(0., 0.),
            Point::new(10., 0.),
            Point::new(20., 0.),
            Point::new(30., 0.),
        ];
        let jet = guide_jet(p, 0., 1.);
        assert!(jet.kappa.abs_max() < 1e-6, "kappa {}", jet.kappa.abs_max());
        assert!(
            jet.kappa_s.abs_max() < 1e-4,
            "kappa_s {}",
            jet.kappa_s.abs_max()
        );
    }
}
