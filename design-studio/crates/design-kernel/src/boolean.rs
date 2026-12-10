use crate::{
    math::Point,
    path::{Contour, area, winding},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Union,
    Subtract,
    Intersect,
    Exclude,
    /// Directed contours share one winding evaluation; this is not a union
    /// of the independently filled operand regions (Sketch operation -1).
    #[serde(rename = "compoundNonzero")]
    CompoundNonzero,
    #[serde(rename = "compoundEvenodd")]
    CompoundEvenodd,
}
impl Operation {
    pub fn compound_rule(self) -> Option<&'static str> {
        match self { Self::CompoundNonzero=>Some("nonzero"),Self::CompoundEvenodd=>Some("evenodd"),_=>None }
    }
}
#[derive(Clone)]
struct Segment {
    a: Point,
    b: Point,
    cuts: Vec<f64>,
}
pub fn boolean(inputs: &[Vec<Contour>], op: Operation) -> Result<Vec<Contour>, String> {
    boolean_with_rules(inputs, op, &[])
}
pub fn boolean_with_rules(
    inputs: &[Vec<Contour>],
    op: Operation,
    even_odd: &[bool],
) -> Result<Vec<Contour>, String> {
    let mut segments: Vec<Segment> = inputs
        .iter()
        .flatten()
        .filter(|c| c.closed)
        .flat_map(|c| {
            c.points.iter().enumerate().map(|(i, a)| Segment {
                a: *a,
                b: c.points[(i + 1) % c.points.len()],
                cuts: vec![0., 1.],
            })
        })
        .filter(|s| (s.b - s.a).length() > 1e-10)
        .collect();
    if segments.len() > 12000 {
        return Err("Boolean input exceeds 12000 edges".into());
    }
    if segments.is_empty() {
        return Ok(Vec::new());
    }
    let magnitude = segments
        .iter()
        .map(|s| s.a.x.abs().max(s.a.y.abs()))
        .fold(1., f64::max);
    let eps = (magnitude * 1e-11).max(1e-8);
    let snap = eps * 4.;
    fn cut(s: &mut Segment, t: f64) {
        if (-1e-9..=1. + 1e-9).contains(&t) {
            s.cuts.push(t.clamp(0., 1.));
        }
    }
    let mut order: Vec<usize> = (0..segments.len()).collect();
    order.sort_by(|a, b| {
        segments[*a]
            .a
            .x
            .min(segments[*a].b.x)
            .total_cmp(&segments[*b].a.x.min(segments[*b].b.x))
    });
    let mut comparisons = 0usize;
    for (at, &i) in order.iter().enumerate() {
        let max_x = segments[i].a.x.max(segments[i].b.x);
        for &j in &order[at + 1..] {
            if segments[j].a.x.min(segments[j].b.x) > max_x + eps {
                break;
            }
            comparisons += 1;
            if comparisons > 20_000_000 {
                return Err("Boolean intersection budget exceeded".into());
            }
            let (a, b) = if i < j {
                let (l, r) = segments.split_at_mut(j);
                (&mut l[i], &mut r[0])
            } else {
                let (l, r) = segments.split_at_mut(i);
                (&mut r[0], &mut l[j])
            };
            if a.a.y.max(a.b.y) + eps < b.a.y.min(b.b.y)
                || b.a.y.max(b.b.y) + eps < a.a.y.min(a.b.y)
            {
                continue;
            }
            let r = a.b - a.a;
            let s = b.b - b.a;
            let q = b.a - a.a;
            let det = r.cross(s);
            if det.abs() > 1e-12 * (r.length() * s.length()).max(1.) {
                let t = q.cross(s) / det;
                let u = q.cross(r) / det;
                if (-1e-9..=1. + 1e-9).contains(&t) && (-1e-9..=1. + 1e-9).contains(&u) {
                    cut(a, t);
                    cut(b, u);
                }
            } else if q.cross(r).abs() <= eps * r.length() {
                cut(a, (b.a - a.a).dot(r) / r.dot(r));
                cut(a, (b.b - a.a).dot(r) / r.dot(r));
                cut(b, (a.a - b.a).dot(s) / s.dot(s));
                cut(b, (a.b - b.a).dot(s) / s.dot(s));
            }
        }
    }
    // Precompute per-input bounding boxes so winding probes skip disjoint shapes
    // without allocating a Vec<bool> per split segment.
    let input_bounds: Vec<Option<(f64, f64, f64, f64)>> = inputs
        .iter()
        .map(|cs| {
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            let mut any = false;
            for c in cs {
                if !c.closed {
                    continue;
                }
                for p in &c.points {
                    min_x = min_x.min(p.x);
                    min_y = min_y.min(p.y);
                    max_x = max_x.max(p.x);
                    max_y = max_y.max(p.y);
                    any = true;
                }
            }
            any.then_some((min_x, min_y, max_x, max_y))
        })
        .collect();
    let input_winding = |i: usize, p: Point| -> i32 {
        let Some((min_x, min_y, max_x, max_y)) = input_bounds[i] else {
            return 0;
        };
        if p.x < min_x || p.x > max_x || p.y < min_y || p.y > max_y {
            return 0;
        }
        winding(p, &inputs[i])
    };
    let input_filled = |i: usize, p: Point| -> bool {
        let w = input_winding(i, p);
        if even_odd.get(i).copied().unwrap_or(true) {
            w.abs() % 2 != 0
        } else {
            w != 0
        }
    };
    let filled = |p: Point| -> bool {
        match op {
            Operation::Union => (0..inputs.len()).any(|i| input_filled(i, p)),
            Operation::Intersect => (0..inputs.len()).all(|i| input_filled(i, p)),
            Operation::Subtract => {
                !inputs.is_empty()
                    && input_filled(0, p)
                    && !(1..inputs.len()).any(|i| input_filled(i, p))
            }
            Operation::Exclude => {
                let mut odd = false;
                for i in 0..inputs.len() {
                    if input_filled(i, p) {
                        odd = !odd;
                    }
                }
                odd
            }
            Operation::CompoundNonzero => {
                (0..inputs.len())
                    .map(|i| i64::from(input_winding(i, p)))
                    .sum::<i64>()
                    != 0
            }
            Operation::CompoundEvenodd => {
                (0..inputs.len())
                    .map(|i| i64::from(input_winding(i, p)))
                    .sum::<i64>()
                    .abs()
                    % 2
                    != 0
            }
        }
    };
    type Key = (i64, i64);
    let key = |p: Point| ((p.x / snap).round() as i64, (p.y / snap).round() as i64);
    let mut edges: BTreeMap<(Key, Key), (Point, Point)> = BTreeMap::new();
    let source_lines: Vec<_> = segments.iter().map(|s| (s.a, s.b)).collect();
    let lines = LineIndex::new(&source_lines);
    let coordinate_noise = 64. * f64::EPSILON * magnitude;
    for s in &mut segments {
        s.cuts.sort_by(f64::total_cmp);
        s.cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-12);
        for pair in s.cuts.windows(2) {
            let mut a = s.a.lerp(s.b, pair[0]);
            let mut b = s.a.lerp(s.b, pair[1]);
            let len = (b - a).length();
            if len < eps {
                continue;
            }
            let mid = a.lerp(b, 0.5);
            // At a shallow stroke join the next boundary can be much closer
            // than the global epsilon. Sample within that local clearance,
            // otherwise both probes cross the thin wedge and a boundary edge
            // disappears. Ignore only coincident lines at arithmetic noise.
            let probe_distance = (len * 0.001).min(eps * 8.);
            let reach = probe_distance * 4.;
            let clearance = lines.clearance(mid, reach, coordinate_noise);
            let normal = (b - a).normal() * probe_distance.min(clearance * 0.25);
            let l = filled(mid + normal);
            let r = filled(mid - normal);
            if l == r {
                continue;
            }
            if !l {
                std::mem::swap(&mut a, &mut b);
            }
            edges.insert((key(a), key(b)), (a, b));
        }
    }
    let mut outgoing: BTreeMap<Key, Vec<(Key, Key)>> = BTreeMap::new();
    for &(a, b) in edges.keys() {
        outgoing.entry(a).or_default().push((a, b));
    }
    let mut visited = BTreeSet::new();
    let mut out = Vec::new();
    for &start in edges.keys() {
        if visited.contains(&start) {
            continue;
        }
        let mut at = start;
        let mut points = Vec::new();
        let mut closed = false;
        for _ in 0..=edges.len() {
            if !visited.insert(at) {
                break;
            }
            let (a, b) = edges[&at];
            points.push(a);
            if at.1 == start.0 {
                closed = true;
                break;
            }
            let back = (a.y - b.y).atan2(a.x - b.x);
            let next = outgoing
                .get(&at.1)
                .into_iter()
                .flatten()
                .filter(|e| !visited.contains(*e))
                .min_by(|a, b| {
                    let (pa, qa) = edges[a];
                    let (pb, qb) = edges[b];
                    let aa =
                        (back - (qa.y - pa.y).atan2(qa.x - pa.x)).rem_euclid(std::f64::consts::TAU);
                    let ab =
                        (back - (qb.y - pb.y).atan2(qb.x - pb.x)).rem_euclid(std::f64::consts::TAU);
                    aa.total_cmp(&ab)
                });
            if let Some(next) = next {
                at = *next;
            } else {
                break;
            }
        }
        if !closed {
            return Err("Boolean boundary did not close; source geometry preserved".into());
        }
        if points.len() >= 3 && area(&points).abs() > eps * eps {
            out.push(Contour {
                points,
                closed: true,
            });
        }
    }
    Ok(out)
}

/// Source lines sorted by their left bound, with a segment tree of right
/// bounds, so the clearance probe visits only lines whose bounding box can
/// meet its `mid ± reach` window instead of scanning every line. The visited
/// set is exactly the linear scan's, so the minimum clearance is unchanged.
struct LineIndex<'a> {
    lines: &'a [(Point, Point)],
    bounds: Vec<[f64; 4]>,
    left: Vec<f64>,
    line: Vec<u32>,
    tree: Vec<f64>,
    pad: usize,
}
impl<'a> LineIndex<'a> {
    fn new(lines: &'a [(Point, Point)]) -> Self {
        let bounds: Vec<[f64; 4]> = lines
            .iter()
            .map(|(p, q)| [p.x.min(q.x), p.x.max(q.x), p.y.min(q.y), p.y.max(q.y)])
            .collect();
        let mut order: Vec<u32> = (0..lines.len() as u32).collect();
        order.sort_by(|a, b| bounds[*a as usize][0].total_cmp(&bounds[*b as usize][0]));
        let left: Vec<f64> = order.iter().map(|i| bounds[*i as usize][0]).collect();
        let pad = lines.len().next_power_of_two().max(1);
        let mut tree = vec![f64::NEG_INFINITY; 2 * pad];
        for (slot, line) in order.iter().enumerate() {
            tree[pad + slot] = bounds[*line as usize][1];
        }
        for node in (1..pad).rev() {
            tree[node] = tree[2 * node].max(tree[2 * node + 1]);
        }
        Self {
            lines,
            bounds,
            left,
            line: order,
            tree,
            pad,
        }
    }
    /// Minimum distance from `mid` to a line whose bounding box overlaps the
    /// `mid ± reach` window, ignoring coincident lines at `noise`.
    fn clearance(&self, mid: Point, reach: f64, noise: f64) -> f64 {
        let hi = mid.x + reach;
        let lo = mid.x - reach;
        let low = mid.y - reach;
        let high = mid.y + reach;
        let limit = self.left.partition_point(|left| *left <= hi);
        let mut best = f64::INFINITY;
        if limit > 0 {
            self.walk(1, 0, self.pad, limit, lo, &mut |line| {
                let [min_x, max_x, min_y, max_y] = self.bounds[line];
                if min_x > hi || max_x < lo || min_y > high || max_y < low {
                    return;
                }
                let (p, q) = self.lines[line];
                let d = q - p;
                let t = ((mid - p).dot(d) / d.dot(d)).clamp(0., 1.);
                let distance = (mid - (p + d * t)).length();
                if distance > noise {
                    best = f64::min(best, distance);
                }
            });
        }
        best
    }
    fn walk(
        &self,
        node: usize,
        start: usize,
        end: usize,
        limit: usize,
        lo: f64,
        visit: &mut impl FnMut(usize),
    ) {
        if start >= limit || self.tree[node] < lo {
            return;
        }
        if end - start == 1 {
            visit(self.line[start] as usize);
            return;
        }
        let mid = (start + end) / 2;
        self.walk(2 * node, start, mid, limit, lo, &mut *visit);
        self.walk(2 * node + 1, mid, end, limit, lo, &mut *visit);
    }
}

#[cfg(test)]
mod clearance_tests {
    use super::{LineIndex, Point};

    /// The linear scan the index replaces: every line is tested.
    fn clearance_linear(lines: &[(Point, Point)], mid: Point, reach: f64, noise: f64) -> f64 {
        lines
            .iter()
            .filter(|(p, q)| {
                mid.x + reach >= p.x.min(q.x)
                    && mid.x - reach <= p.x.max(q.x)
                    && mid.y + reach >= p.y.min(q.y)
                    && mid.y - reach <= p.y.max(q.y)
            })
            .filter_map(|(p, q)| {
                let d = *q - *p;
                let t = ((mid - *p).dot(d) / d.dot(d)).clamp(0., 1.);
                let distance = (mid - (*p + d * t)).length();
                (distance > noise).then_some(distance)
            })
            .fold(f64::INFINITY, f64::min)
    }

    /// Deterministic xorshift so the equivalence check needs no dependency.
    fn next(state: &mut u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state
    }
    fn unit(state: &mut u64) -> f64 {
        (next(state) >> 11) as f64 / (1u64 << 53) as f64
    }

    #[test]
    fn indexed_clearance_matches_the_linear_scan_bitwise() {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        for round in 0..64 {
            let count = [0, 1, 2, 3, 7, 64, 257, 1200][round % 8];
            let mut lines: Vec<(Point, Point)> = Vec::with_capacity(count);
            for i in 0..count {
                // Every twelfth line repeats its predecessor so coincident
                // edges are covered as well.
                if i % 12 == 11 && i > 0 {
                    lines.push(lines[i - 1]);
                    continue;
                }
                let a = Point::new(unit(&mut state) * 800. - 400., unit(&mut state) * 800. - 400.);
                let (dx, dy) = (unit(&mut state) - 0.5, unit(&mut state) - 0.5);
                // Mix long spanning lines with ordinary short segments.
                let scale = if unit(&mut state) < 0.1 { 700. } else { 40. };
                lines.push((a, Point::new(a.x + dx * scale, a.y + dy * scale)));
            }
            let index = LineIndex::new(&lines);
            for probe in 0..200usize {
                let mid = if lines.is_empty() {
                    Point::new(unit(&mut state) * 4. - 2., unit(&mut state) * 4. - 2.)
                } else {
                    match probe % 4 {
                        // Probe on a vertex, on a line, and in free space.
                        0 => {
                            Point::new(unit(&mut state) * 800. - 400., unit(&mut state) * 800. - 400.)
                        }
                        1 => lines[probe % lines.len()].0,
                        2 => {
                            let (p, q) = lines[probe % lines.len()];
                            p.lerp(q, unit(&mut state))
                        }
                        _ => Point::new(unit(&mut state) * 4. - 2., unit(&mut state) * 4. - 2.),
                    }
                };
                for reach in [0., 1e-9, 32. * 1e-8, 1e-3, 3.] {
                    for noise in [0., 64. * f64::EPSILON * 400.] {
                        assert_eq!(
                            index.clearance(mid, reach, noise).to_bits(),
                            clearance_linear(&lines, mid, reach, noise).to_bits(),
                            "round {round} probe {probe} reach {reach} noise {noise}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn indexed_clearance_keeps_non_finite_probeline_results() {
        // A non-finite coordinate neither enters the fold nor panics.
        let lines = [
            (Point::new(f64::NAN, 0.), Point::new(4., 0.)),
            (Point::new(0., 0.), Point::new(0., 10.)),
        ];
        let index = LineIndex::new(&lines);
        assert_eq!(
            index.clearance(Point::new(0., 0.), 0.5, 0.).to_bits(),
            clearance_linear(&lines, Point::new(0., 0.), 0.5, 0.).to_bits()
        );
        assert_eq!(index.clearance(Point::new(100., 100.), 0.5, 0.), f64::INFINITY);
    }
}
