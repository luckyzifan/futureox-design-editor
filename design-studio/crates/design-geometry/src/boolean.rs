use crate::{
    math::Point,
    path::{Contour, area},
};
use foldhash::{HashMap, HashMapExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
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
        match self {
            Self::CompoundNonzero => Some("nonzero"),
            Self::CompoundEvenodd => Some("evenodd"),
            _ => None,
        }
    }
}

/// Per-subpath boolean operator for operands (index >= 1) inside a flat
/// Combined Shape, matching Sketch 2026.4.2 (`-1` None, `0` Union,
/// `1` Subtract, `2` Intersect, `3` Difference/Exclude).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OperandOperation {
    None,
    Union,
    Subtract,
    Intersect,
    Exclude,
}

impl OperandOperation {
    pub fn to_operation(self) -> Option<Operation> {
        match self {
            Self::None => None,
            Self::Union => Some(Operation::Union),
            Self::Subtract => Some(Operation::Subtract),
            Self::Intersect => Some(Operation::Intersect),
            Self::Exclude => Some(Operation::Exclude),
        }
    }

    pub fn from_operation(op: Operation) -> Self {
        match op {
            Operation::Union => Self::Union,
            Operation::Subtract => Self::Subtract,
            Operation::Intersect => Self::Intersect,
            Operation::Exclude => Self::Exclude,
            Operation::CompoundNonzero | Operation::CompoundEvenodd => Self::None,
        }
    }

    pub fn sketch_code(self) -> i64 {
        match self {
            Self::None => -1,
            Self::Union => 0,
            Self::Subtract => 1,
            Self::Intersect => 2,
            Self::Exclude => 3,
        }
    }

    pub fn from_sketch_code(code: i64) -> Option<Self> {
        match code {
            -1 => Some(Self::None),
            0 => Some(Self::Union),
            1 => Some(Self::Subtract),
            2 => Some(Self::Intersect),
            3 => Some(Self::Exclude),
            _ => None,
        }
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
    let weld_tol = eps * 2.;
    intersect(&mut segments, eps, 0)?;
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
    let winding_indices: Vec<WindingIndex> =
        inputs.iter().map(|cs| WindingIndex::new(cs)).collect();
    let input_winding = |i: usize, p: Point| -> i32 {
        let Some((min_x, min_y, max_x, max_y)) = input_bounds[i] else {
            return 0;
        };
        if p.x < min_x || p.x > max_x || p.y < min_y || p.y > max_y {
            return 0;
        }
        winding_indices[i].winding(p)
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
    let mut raw_edges: Vec<(Point, Point)> = Vec::new();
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
            raw_edges.push((a, b));
        }
    }
    // Weld endpoints with a translation-invariant 3x3 spatial neighbor search +
    // union-find rather than axis-aligned grid rounding, which splits shared
    // intersections across half-cell boundaries on micro-offset overlaps.
    let mut endpoints: Vec<Point> = Vec::with_capacity(raw_edges.len() * 2);
    for &(a, b) in &raw_edges {
        endpoints.push(a);
        endpoints.push(b);
    }
    let mut parent: Vec<usize> = (0..endpoints.len()).collect();
    fn uf_find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let cell = weld_tol;
    let weld_sq = weld_tol * weld_tol;
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::with_capacity(endpoints.len());
    for (i, &p) in endpoints.iter().enumerate() {
        let cx = (p.x / cell).floor() as i64;
        let cy = (p.y / cell).floor() as i64;
        for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(bucket) = grid.get(&(cx + dx, cy + dy)) {
                    for &j in bucket {
                        let d = p - endpoints[j];
                        if d.x * d.x + d.y * d.y <= weld_sq {
                            let ra = uf_find(&mut parent, i);
                            let rb = uf_find(&mut parent, j);
                            if ra != rb {
                                if ra < rb {
                                    parent[rb] = ra;
                                } else {
                                    parent[ra] = rb;
                                }
                            }
                        }
                    }
                }
            }
        }
        grid.entry((cx, cy)).or_default().push(i);
    }
    // Assign deterministic coordinate-sorted keys to welded clusters so contour
    // traversal always starts from the leftmost-lowest vertex (outer contour
    // before inner holes), matching coordinate-ordered graph extraction.
    let mut roots: Vec<(usize, Point)> = Vec::new();
    for i in 0..endpoints.len() {
        if uf_find(&mut parent, i) == i {
            roots.push((i, endpoints[i]));
        }
    }
    roots.sort_by(|a, b| {
        a.1.x
            .total_cmp(&b.1.x)
            .then_with(|| a.1.y.total_cmp(&b.1.y))
            .then_with(|| a.0.cmp(&b.0))
    });
    let mut rank = vec![0usize; endpoints.len()];
    for (r, &(root, _)) in roots.iter().enumerate() {
        rank[root] = r;
    }
    type Key = usize;
    let mut edges: BTreeMap<(Key, Key), (Point, Point)> = BTreeMap::new();
    for (idx, &(a, b)) in raw_edges.iter().enumerate() {
        let ka = rank[uf_find(&mut parent, idx * 2)];
        let kb = rank[uf_find(&mut parent, idx * 2 + 1)];
        if ka == kb {
            continue;
        }
        edges.insert((ka, kb), (a, b));
    }
    // Cancel zero-width slits/hairs whose opposite edges collapsed onto the
    // same welded vertex pair, keeping vertex in-degree == out-degree.
    let pairs: Vec<(Key, Key)> = edges
        .keys()
        .copied()
        .filter(|&(a, b)| a < b && edges.contains_key(&(b, a)))
        .collect();
    for (a, b) in pairs {
        edges.remove(&(a, b));
        edges.remove(&(b, a));
    }
    // Walk the edges over a dense index instead of a tree lookup per step.
    // `order` is the key sequence of `edges`, so contours still start in
    // sorted key order. Every key is a welded-vertex rank and the keys are
    // sorted by (from, to), so the edges leaving vertex `v` are one run of
    // `order`, `leaving[v]..leaving[v + 1]`, in ascending key order, and
    // `visited` is a flag per edge. The candidates at a junction are the same
    // ones in the same order, compared on the same points.
    let order: Vec<(Key, Key)> = edges.keys().copied().collect();
    let edge_points: Vec<(Point, Point)> = edges.values().copied().collect();
    let mut leaving = vec![0usize; roots.len() + 1];
    for &(a, _) in &order {
        leaving[a + 1] += 1;
    }
    for v in 1..leaving.len() {
        leaving[v] += leaving[v - 1];
    }
    let mut visited = vec![false; order.len()];
    let mut out = Vec::new();
    for (first, &start) in order.iter().enumerate() {
        if visited[first] {
            continue;
        }
        let mut at = first;
        let mut points = Vec::new();
        let mut closed = false;
        for _ in 0..=order.len() {
            if visited[at] {
                break;
            }
            visited[at] = true;
            let (a, b) = edge_points[at];
            points.push(a);
            if order[at].1 == start.0 {
                closed = true;
                break;
            }
            let back = (a.y - b.y).atan2(a.x - b.x);
            let next = (leaving[order[at].1]..leaving[order[at].1 + 1])
                .filter(|e| !visited[*e])
                .min_by(|a, b| {
                    #[cfg(test)]
                    TURN_COMPARISONS.with(|turns| turns.set(turns.get() + 1));
                    let (pa, qa) = edge_points[*a];
                    let (pb, qb) = edge_points[*b];
                    let aa =
                        (back - (qa.y - pa.y).atan2(qa.x - pa.x)).rem_euclid(std::f64::consts::TAU);
                    let ab =
                        (back - (qb.y - pb.y).atan2(qb.x - pb.x)).rem_euclid(std::f64::consts::TAU);
                    aa.total_cmp(&ab)
                });
            if let Some(next) = next {
                at = next;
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

const INTERSECTION_BUDGET: usize = 20_000_000;

#[inline]
fn cut(s: &mut Segment, t: f64) {
    if (-1e-9..=1. + 1e-9).contains(&t) {
        s.cuts.push(t.clamp(0., 1.));
    }
}

/// Whether two segments are too far apart on y for their bounding boxes to
/// meet: the sweep's own test, so every path rejects the same pairs.
#[inline]
fn apart_on_y(a: &Segment, b: &Segment, eps: f64) -> bool {
    a.a.y.max(a.b.y) + eps < b.a.y.min(b.b.y) || b.a.y.max(b.b.y) + eps < a.a.y.min(a.b.y)
}

/// Cut a pair whose bounding boxes meet, in the lower-index-first order the
/// scan takes them in. Long diagonals pass the box test as often as not, so
/// this is the loop body it replaced and stays inline.
#[inline(always)]
fn cut_pair(segments: &mut [Segment], i: usize, j: usize, eps: f64) {
    let (a, b) = if i < j {
        let (l, r) = segments.split_at_mut(j);
        (&mut l[i], &mut r[0])
    } else {
        let (l, r) = segments.split_at_mut(i);
        (&mut r[0], &mut l[j])
    };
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

/// Test one pair in the lower-index-first order of the original scan, for
/// the index walk.
fn cross(segments: &mut [Segment], i: usize, j: usize, eps: f64) {
    if !apart_on_y(&segments[i], &segments[j], eps) {
        cut_pair(segments, i, j, eps);
    }
}

/// Intervals on one axis, ordered by their lower bound under a segment tree of
/// the upper bound, so a window reaches only the intervals whose span can
/// meet it. `bound(i)` gives the two bounds of interval `i`.
struct Spans {
    /// Each lower bound with its interval, ordered by the bound.
    order: Vec<(f64, u32)>,
    /// The upper bounds in ascending order, sorted on the first count.
    upper: std::cell::OnceCell<Vec<f64>>,
    tree: Vec<f64>,
    pad: usize,
}
impl Spans {
    fn new(count: usize, bound: impl Fn(usize) -> (f64, f64)) -> Self {
        // The keys are taken once and sorted with what they order: a sort
        // that recomputed them in its comparator would call `bound` twice
        // per comparison.
        let mut order: Vec<(f64, u32)> = (0..count as u32)
            .map(|i| (bound(i as usize).0, i))
            .collect();
        order.sort_by(|a, b| a.0.total_cmp(&b.0));
        let pad = count.next_power_of_two().max(1);
        let mut tree = vec![f64::NEG_INFINITY; 2 * pad];
        for (slot, &(_, i)) in order.iter().enumerate() {
            tree[pad + slot] = bound(i as usize).1;
        }
        for node in (1..pad).rev() {
            tree[node] = tree[2 * node].max(tree[2 * node + 1]);
        }
        Self {
            order,
            upper: std::cell::OnceCell::new(),
            tree,
            pad,
        }
    }
    /// Count of intervals whose lower bound is at most `hi`.
    fn limit(&self, hi: f64) -> usize {
        self.order.partition_point(|(lower, _)| *lower <= hi)
    }
    /// Count of intervals that meet `[lo, hi]` with upper bounds widened by
    /// `slack`: those starting at or before `hi`, less those ending below
    /// `lo`. An interval that ends below `lo` starts there too, so none of
    /// those starts after `hi` when `lo <= hi`; the difference is then exact
    /// and costs two binary searches.
    fn meeting(&self, lo: f64, hi: f64, slack: f64) -> usize {
        let upper = self.upper.get_or_init(|| {
            let mut upper = self.tree[self.pad..self.pad + self.order.len()].to_vec();
            upper.sort_by(f64::total_cmp);
            upper
        });
        self.limit(hi)
            .saturating_sub(upper.partition_point(|upper| upper + slack < lo))
    }
    /// Visit the intervals that meet `[lo, hi]` until `visit` returns
    /// `false`.
    fn reach_while(&self, lo: f64, hi: f64, slack: f64, visit: &mut impl FnMut(usize) -> bool) {
        let reach = Reach {
            limit: self.limit(hi),
            lo,
            slack,
        };
        if reach.limit > 0 {
            self.walk(1, 0, self.pad, reach, visit);
        }
    }
    fn walk(
        &self,
        node: usize,
        start: usize,
        end: usize,
        reach: Reach,
        visit: &mut impl FnMut(usize) -> bool,
    ) -> bool {
        if start >= reach.limit || self.tree[node] + reach.slack < reach.lo {
            return true;
        }
        if end - start == 1 {
            return visit(self.order[start].1 as usize);
        }
        let mid = (start + end) / 2;
        self.walk(2 * node, start, mid, reach, &mut *visit)
            && self.walk(2 * node + 1, mid, end, reach, visit)
    }

    /// Clearance windows use literal endpoints, with no intersection epsilon.
    fn reach_all(&self, lo: f64, hi: f64, visit: &mut impl FnMut(usize)) {
        let limit = self.limit(hi);
        if limit > 0 {
            self.walk_all(1, 0, self.pad, limit, lo, visit);
        }
    }
    fn walk_all(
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
            visit(self.order[start].1 as usize);
            return;
        }
        let mid = (start + end) / 2;
        self.walk_all(2 * node, start, mid, limit, lo, &mut *visit);
        self.walk_all(2 * node + 1, mid, end, limit, lo, &mut *visit);
    }
}

/// What the tree walk of [`Spans`] needs at every node.
#[derive(Clone, Copy)]
struct Reach {
    /// Slots from this index on start beyond the window.
    limit: usize,
    lo: f64,
    slack: f64,
}

#[cfg(test)]
thread_local! {
    /// Scans the y index served in this thread.
    static INDEXED_SCANS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// Lines the clearance probe reached in this thread.
    static CLEARANCE_LEAVES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// Turns the contour walk compared in this thread.
    static TURN_COMPARISONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Two boundaries of a window on a tree of this height, plus a first leaf.
fn nodes(pad: usize) -> usize {
    4 * pad.trailing_zeros() as usize + 4
}

/// A walk that would visit past a quarter of the input is crowded enough to
/// index the other axis.
fn budget(count: usize, nodes: usize) -> usize {
    (count / 4).max(nodes)
}

/// Long scans that add up to this multiple of the input have cost as much as
/// sorting the other axis.
const LONG_SCANS: usize = 16;

/// A scan past this many tree nodes per leaf is long enough for the index to
/// shorten.
const LONG: usize = 4;

/// Scans the y index is tried on before it has to have served a quarter of
/// them. An input whose long scans it does not shorten then keeps the plain
/// scan and stops paying for the counting.
const INDEX_TRIAL: usize = 64;

/// Clearance windows the leaves are counted for before the index takes the
/// input as never crowded and returns to the uncounted x walk.
const CLEARANCE_TRIAL: usize = 64;

/// A clearance window: `mid ± reach` on both axes.
#[derive(Clone, Copy)]
struct Window {
    lo: f64,
    hi: f64,
    low: f64,
    high: f64,
}

/// Cut every segment pair whose bounding boxes meet. Sweeping on x alone walks
/// all pairs that overlap horizontally, so a pile of wide bars costs n²/4 tests
/// although hardly any of them share a row. The scan below is the original
/// one. Once the long scans have added up to far more than a linear pass, y is
/// indexed and every later long scan has its pairs counted there first; when
/// far fewer meet, they come from an index ordered by min-y under a segment
/// tree of max-y instead:
///
/// * forward in min-x order while `min_x <= max_x + eps`, the original scan;
/// * every later segment in x order whose y span meets the current one.
///
/// Both reach the same pairs. The scan is kept unless the y count is smaller
/// by more than what its tree nodes cost. A pair belongs to its later segment
/// in x order and the leaf predicates are the scan's own expressions, so the
/// tested set is unchanged, and cuts depend only on the immutable endpoints of
/// a pair, so the order pairs are found in cannot change them. The index
/// assumes finite bounds and is never built without them. Only tested pairs
/// count against the budget, which comes in and goes out by value so the
/// scan keeps its count in a register.
fn intersect(segments: &mut [Segment], eps: f64, mut tested: usize) -> Result<usize, String> {
    let count = segments.len();
    let mut order: Vec<usize> = (0..count).collect();
    order.sort_by(|a, b| {
        segments[*a]
            .a
            .x
            .min(segments[*a].b.x)
            .total_cmp(&segments[*b].a.x.min(segments[*b].b.x))
    });
    let nodes = nodes(count.next_power_of_two().max(1));
    let crowded = count.saturating_mul(LONG_SCANS);
    let mut long = 0usize;
    // The y index and each segment's rank in x order, and the trial it is on.
    let mut index: Option<(Spans, Vec<usize>)> = None;
    let mut trial = Some((0usize, 0usize));
    let mut retired = false;
    for (at, &i) in order.iter().enumerate() {
        let max_x = segments[i].a.x.max(segments[i].b.x);
        let hi = max_x + eps;
        let mut drop_index = false;
        let indexed = match &index {
            Some((rows, rank)) => {
                let scan =
                    order.partition_point(|&j| segments[j].a.x.min(segments[j].b.x) <= hi) - at - 1;
                if scan > nodes {
                    // Three tree nodes for every segment the y index reaches.
                    let indexed = rows
                        .meeting(
                            segments[i].a.y.min(segments[i].b.y),
                            segments[i].a.y.max(segments[i].b.y) + eps,
                            eps,
                        )
                        .saturating_mul(3)
                        + nodes
                        <= scan;
                    if let Some((consulted, served)) = trial {
                        let (consulted, served) = (consulted + 1, served + usize::from(indexed));
                        trial = Some((consulted, served));
                        if consulted == INDEX_TRIAL {
                            drop_index = served * 4 < consulted;
                            trial = None;
                        }
                    }
                    indexed.then_some((rows, rank))
                } else {
                    None
                }
            }
            None => None,
        };
        let used_index = indexed.is_some();
        if let Some((rows, rank)) = indexed {
            #[cfg(test)]
            INDEXED_SCANS.with(|scans| scans.set(scans.get() + 1));
            // The window is the sweep's own test: this segment's y span, its
            // end widened by `eps`, against each pair's lower y bound.
            let (base, top) = (
                segments[i].a.y.min(segments[i].b.y),
                segments[i].a.y.max(segments[i].b.y) + eps,
            );
            let mut failure = None;
            rows.reach_while(base, top, eps, &mut |j| {
                if rank[j] > at && segments[j].a.x.min(segments[j].b.x) <= hi {
                    tested += 1;
                    if tested > INTERSECTION_BUDGET {
                        failure = Some("Boolean intersection budget exceeded".to_owned());
                        return false;
                    }
                    cross(segments, i, j, eps);
                }
                true
            });
            if let Some(error) = failure {
                return Err(error);
            }
        }
        // The trial decides whether future scans should keep the index.
        if drop_index {
            index = None;
            retired = true;
        }
        if used_index {
            continue;
        }
        let mut length = 0;
        for &j in &order[at + 1..] {
            if segments[j].a.x.min(segments[j].b.x) > max_x + eps {
                break;
            }
            tested += 1;
            if tested > INTERSECTION_BUDGET {
                return Err("Boolean intersection budget exceeded".into());
            }
            if !apart_on_y(&segments[i], &segments[j], eps) {
                cut_pair(segments, i, j, eps);
            }
            length += 1;
        }
        // Only a long scan is what the index can shorten.
        if length > LONG * nodes {
            long += length;
        }
        if index.is_none() && !retired && long > crowded {
            // Checked here, when the index is first wanted, so that inputs
            // which never want it do not pay for the pass.
            if !segments.iter().all(|s| s.a.finite() && s.b.finite()) {
                retired = true;
                continue;
            }
            let rows = Spans::new(count, |i| {
                (
                    segments[i].a.y.min(segments[i].b.y),
                    segments[i].a.y.max(segments[i].b.y),
                )
            });
            let mut rank = vec![0; count];
            for (at, &i) in order.iter().enumerate() {
                rank[i] = at;
            }
            index = Some((rows, rank));
        }
    }
    Ok(tested)
}

/// Closed-contour edges of one operand with a segment tree over their maximum
/// `y`, so a probe visits only the edges whose vertical span can contain
/// `point.y` instead of every edge of the operand.
///
/// `path::winding` accumulates a signed integer over exactly these edges. Both
/// of its per-edge terms require `min(a.y, b.y) <= point.y < max(a.y, b.y)`,
/// so the visited set is a superset of the contributing set and re-applying the
/// same per-edge predicate yields the same sum, which is order-independent.
struct WindingIndex {
    a: Vec<Point>,
    b: Vec<Point>,
    /// Edge indices sorted by `min_y`.
    order: Vec<u32>,
    /// `min_y` in that sorted order.
    left: Vec<f64>,
    /// Segment tree of the maximum `max_y` per subtree.
    tree: Vec<f64>,
    pad: usize,
}

impl WindingIndex {
    fn new(contours: &[Contour]) -> Self {
        let mut a = Vec::new();
        let mut b = Vec::new();
        for c in contours {
            let n = c.points.len();
            if !c.closed || n == 0 {
                continue;
            }
            for i in 0..n {
                a.push(c.points[i]);
                b.push(c.points[(i + 1) % n]);
            }
        }
        let count = a.len();
        let mut order: Vec<u32> = (0..count as u32).collect();
        order.sort_by(|x, y| {
            let (x, y) = (*x as usize, *y as usize);
            a[x].y.min(b[x].y).total_cmp(&a[y].y.min(b[y].y))
        });
        let left: Vec<f64> = order
            .iter()
            .map(|i| a[*i as usize].y.min(b[*i as usize].y))
            .collect();
        let pad = count.next_power_of_two().max(1);
        let mut tree = vec![f64::NEG_INFINITY; 2 * pad];
        for (slot, edge) in order.iter().enumerate() {
            let i = *edge as usize;
            tree[pad + slot] = a[i].y.max(b[i].y);
        }
        for node in (1..pad).rev() {
            tree[node] = tree[2 * node].max(tree[2 * node + 1]);
        }
        Self {
            a,
            b,
            order,
            left,
            tree,
            pad,
        }
    }

    fn winding(&self, point: Point) -> i32 {
        let limit = self.left.partition_point(|min_y| *min_y <= point.y);
        let mut total = 0i32;
        if limit > 0 {
            self.walk(1, 0, self.pad, limit, point, &mut total);
        }
        total
    }

    fn walk(
        &self,
        node: usize,
        start: usize,
        end: usize,
        limit: usize,
        point: Point,
        total: &mut i32,
    ) {
        if start >= limit || self.tree[node] <= point.y {
            return;
        }
        if end - start == 1 {
            let i = self.order[start] as usize;
            let (a, b) = (self.a[i], self.b[i]);
            if a.y <= point.y && b.y > point.y {
                if (b - a).cross(point - a) > 0. {
                    *total += 1;
                }
            } else if a.y > point.y && b.y <= point.y && (b - a).cross(point - a) < 0. {
                *total -= 1;
            }
            return;
        }
        let mid = (start + end) / 2;
        self.walk(2 * node, start, mid, limit, point, total);
        self.walk(2 * node + 1, mid, end, limit, point, total);
    }
}

/// Source lines indexed on x by its left bound under a segment tree of right
/// bounds, so the clearance probe visits only lines whose bounding box can
/// meet its `mid ± reach` window instead of scanning every line. A window the
/// x walk crowds past the budget has y indexed once; from then on both axes
/// are counted and the one that certainly reaches fewer lines is walked, so
/// wide bars that share an x span but not a row are cut by their rows while
/// round shapes never build the second index. Either walk reaches every line
/// the x-only walk kept and the minimum does not depend on visit order, so
/// the clearance is unchanged.
struct LineIndex<'a> {
    lines: &'a [(Point, Point)],
    bounds: Vec<[f64; 4]>,
    x: Spans,
    /// Built by the first crowded window.
    y: std::cell::OnceCell<Spans>,
    /// Windows probed while it is still open whether this input has a
    /// crowded one at all.
    trial: std::cell::Cell<usize>,
    /// Set once the trial found none: the leaves are not counted any more.
    uncrowded: std::cell::Cell<bool>,
}
impl<'a> LineIndex<'a> {
    fn new(lines: &'a [(Point, Point)]) -> Self {
        let bounds: Vec<[f64; 4]> = lines
            .iter()
            .map(|(p, q)| [p.x.min(q.x), p.x.max(q.x), p.y.min(q.y), p.y.max(q.y)])
            .collect();
        let x = Spans::new(lines.len(), |i| (bounds[i][0], bounds[i][1]));
        Self {
            x,
            y: std::cell::OnceCell::new(),
            trial: std::cell::Cell::new(0),
            uncrowded: std::cell::Cell::new(false),
            lines,
            bounds,
        }
    }
    /// Minimum distance from `mid` to a line whose bounding box overlaps the
    /// `mid ± reach` window, ignoring coincident lines at `noise`.
    #[inline]
    fn clearance(&self, mid: Point, reach: f64, noise: f64) -> f64 {
        let window = Window {
            lo: mid.x - reach,
            hi: mid.x + reach,
            low: mid.y - reach,
            high: mid.y + reach,
        };
        // Every walk is the x-only one once the trial found no crowded
        // window, so its leaves are not counted.
        if self.uncrowded.get() {
            let mut best = f64::INFINITY;
            self.x.reach_all(window.lo, window.hi, &mut |line| {
                self.reach(line, mid, window, noise, &mut best)
            });
            return best;
        }
        let (best, crowded) = self.counted_clearance(mid, window, noise);
        // Once y is indexed every window counts, crowded or not, so only an
        // input that has not needed it yet can turn out never to.
        if !crowded && self.y.get().is_none() && self.trial.get() < CLEARANCE_TRIAL {
            let trial = self.trial.get() + 1;
            self.trial.set(trial);
            self.uncrowded.set(trial == CLEARANCE_TRIAL);
        }
        best
    }
    /// Fold a reached line into `best` when its bounding box meets the window.
    #[inline]
    fn reach(&self, line: usize, mid: Point, window: Window, noise: f64, best: &mut f64) {
        #[cfg(test)]
        CLEARANCE_LEAVES.with(|leaves| leaves.set(leaves.get() + 1));
        let [min_x, max_x, min_y, max_y] = self.bounds[line];
        if min_x > window.hi || max_x < window.lo || min_y > window.high || max_y < window.low {
            return;
        }
        let (p, q) = self.lines[line];
        let d = q - p;
        let t = ((mid - p).dot(d) / d.dot(d)).clamp(0., 1.);
        let distance = (mid - (p + d * t)).length();
        if distance > noise {
            *best = f64::min(*best, distance);
        }
    }
    /// The probe with its leaves counted, which also tells whether the window
    /// crowded past the budget. A crowded one indexes y; from then on both
    /// axes are counted and the one that certainly reaches fewer lines is
    /// walked.
    fn counted_clearance(&self, mid: Point, window: Window, noise: f64) -> (f64, bool) {
        let Window { lo, hi, low, high } = window;
        let nodes = nodes(self.x.pad);
        // Ties keep the x walk, which is the one the x-only index took.
        let fewer_on_y = |y: &Spans| {
            self.x.limit(hi) > nodes
                && y.meeting(low, high, 0.) + nodes / 4 < self.x.meeting(lo, hi, 0.)
        };
        let mut best = f64::INFINITY;
        let y = if let Some(y) = self.y.get() {
            y
        } else {
            // Only the initial x trial needs to count leaves and stop early.
            let limit = budget(self.bounds.len(), nodes);
            let mut seen = 0;
            self.x.reach_while(lo, hi, 0., &mut |line| {
                seen += 1;
                if seen > limit {
                    return false;
                }
                self.reach(line, mid, window, noise, &mut best);
                true
            });
            if seen <= limit {
                return (best, false);
            }
            self.y.get_or_init(|| {
                Spans::new(self.bounds.len(), |i| {
                    (self.bounds[i][2], self.bounds[i][3])
                })
            })
        };
        let (axis, start, end) = if fewer_on_y(y) {
            (y, low, high)
        } else {
            (&self.x, lo, hi)
        };
        // Folding the same distance twice leaves the minimum unchanged.
        axis.reach_all(start, end, &mut |line| {
            self.reach(line, mid, window, noise, &mut best)
        });
        (best, true)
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
                let a = Point::new(
                    unit(&mut state) * 800. - 400.,
                    unit(&mut state) * 800. - 400.,
                );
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
                        0 => Point::new(
                            unit(&mut state) * 800. - 400.,
                            unit(&mut state) * 800. - 400.,
                        ),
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
    fn crowded_clearance_indexes_y_and_matches_the_linear_scan_bitwise() {
        // 800 wide bars. A window on a bar's long edge meets every other bar's
        // long edges on x, far past the budget, and four lines on y.
        let mut lines: Vec<(Point, Point)> = Vec::new();
        for i in 0..800 {
            let (x, y) = (3. * (i % 5) as f64, i as f64 * 20.);
            for (a, b) in [
                (Point::new(x, y), Point::new(x + 3000., y)),
                (Point::new(x + 3000., y), Point::new(x + 3000., y + 12.)),
                (Point::new(x + 3000., y + 12.), Point::new(x, y + 12.)),
                (Point::new(x, y + 12.), Point::new(x, y)),
            ] {
                lines.push((a, b));
            }
        }
        let index = LineIndex::new(&lines);
        assert!(index.y.get().is_none(), "no window has been crowded yet");
        assert_eq!(super::CLEARANCE_LEAVES.replace(0), 0);
        let mut crowded = 0;
        for probe in 0..3200 {
            let (a, b) = lines[probe % lines.len()];
            let mid = if probe % 3 == 0 { a } else { a.lerp(b, 0.37) };
            for reach in [0., 1e-3, 3.] {
                for noise in [0., 64. * f64::EPSILON * 400.] {
                    assert_eq!(
                        index.clearance(mid, reach, noise).to_bits(),
                        clearance_linear(&lines, mid, reach, noise).to_bits(),
                        "probe {probe} reach {reach} noise {noise}"
                    );
                }
            }
            if index.y.get().is_some() {
                crowded += 1;
            }
        }
        assert!(crowded > 3100, "the y index served {crowded} probes");
        // The x walk alone would reach about 2400 lines per window here; the
        // y walks reach a few dozen. This is what the index is for: having it
        // built is not enough if later windows stop using it.
        let leaves = super::CLEARANCE_LEAVES.replace(0);
        assert!(leaves < 3200 * 3 * 2 * 100, "{leaves} lines reached");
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
        assert_eq!(
            index.clearance(Point::new(100., 100.), 0.5, 0.),
            f64::INFINITY
        );
    }

    #[test]
    fn micro_offset_subtraction_closes_all_200_sweeps_2684() {
        use super::{Operation, boolean};
        use crate::path::Contour;
        let rect = |x: f64, y: f64, w: f64, h: f64| {
            vec![Contour {
                closed: true,
                points: vec![
                    Point::new(x, y),
                    Point::new(x + w, y),
                    Point::new(x + w, y + h),
                    Point::new(x, y + h),
                ],
            }]
        };
        let base = rect(0., 0., 100., 100.);
        for k in 0..200_i32 {
            let delta = 1e-8 * f64::from(k - 100);
            let shifted = rect(delta, delta, 100., 100.);
            for op in [
                Operation::Subtract,
                Operation::Union,
                Operation::Intersect,
                Operation::Exclude,
            ] {
                let res = boolean(&[base.clone(), shifted.clone()], op);
                assert!(
                    res.is_ok(),
                    "micro-offset k={k} delta={delta:e} op={op:?} failed: {:?}",
                    res.err()
                );
            }
        }
        // Also test at non-zero translation origins (e.g. 500.1234567) to ensure
        // translation invariance across grid-cell boundaries.
        for origin in [0.0, 17.3456789, 512.0, -333.777] {
            let a = rect(origin, origin, 100., 100.);
            for k in -20..=20_i32 {
                let delta = 1e-8 * f64::from(k);
                let b = rect(origin + delta, origin + delta, 100., 100.);
                let res = boolean(&[a.clone(), b], Operation::Subtract);
                assert!(res.is_ok(), "origin={origin} k={k} failed: {:?}", res.err());
            }
        }
    }
}

#[cfg(test)]
mod intersection_index_tests {
    use super::{INDEXED_SCANS, Point, Segment, Spans, intersect};

    /// Deterministic xorshift so the equivalence checks need no dependency.
    fn next(state: &mut u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state
    }
    fn unit(state: &mut u64) -> f64 {
        (next(state) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn segments(contours: &[(&[Point], bool)]) -> Vec<Segment> {
        contours
            .iter()
            .filter(|(points, closed)| *closed && points.len() >= 2)
            .flat_map(|(points, _)| {
                points.iter().enumerate().map(|(i, a)| Segment {
                    a: *a,
                    b: points[(i + 1) % points.len()],
                    cuts: vec![0., 1.],
                })
            })
            .collect()
    }

    fn cut(s: &mut Segment, t: f64) {
        if (-1e-9..=1. + 1e-9).contains(&t) {
            s.cuts.push(t.clamp(0., 1.));
        }
    }

    /// The x-only sweep the index replaces, as it was written.
    fn sweep(segments: &mut [Segment], eps: f64) {
        let mut order: Vec<usize> = (0..segments.len()).collect();
        order.sort_by(|a, b| {
            segments[*a]
                .a
                .x
                .min(segments[*a].b.x)
                .total_cmp(&segments[*b].a.x.min(segments[*b].b.x))
        });
        for (at, &i) in order.iter().enumerate() {
            let max_x = segments[i].a.x.max(segments[i].b.x);
            for &j in &order[at + 1..] {
                if segments[j].a.x.min(segments[j].b.x) > max_x + eps {
                    break;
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
    }

    /// Cuts in a canonical order: the pair that produced a cut does not
    /// depend on the order pairs are found in.
    fn canonical(segments: &[Segment]) -> Vec<Vec<u64>> {
        segments
            .iter()
            .map(|s| {
                let mut cuts = s.cuts.clone();
                cuts.sort_by(f64::total_cmp);
                cuts.iter().map(|t| t.to_bits()).collect()
            })
            .collect()
    }

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Point> {
        vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ]
    }

    /// Star-shaped polygons with repeated, collinear and coincident vertices.
    fn blob(state: &mut u64, count: usize, center: Point, radius: f64) -> Vec<Point> {
        (0..count)
            .map(|i| match i % 13 {
                0 => center,
                1 => Point::new(center.x + radius, center.y),
                2 => Point::new(center.x, center.y + radius),
                _ => {
                    let angle = std::f64::consts::TAU * i as f64 / count as f64;
                    let r = radius * (0.2 + 0.8 * unit(state));
                    Point::new(center.x + angle.cos() * r, center.y + angle.sin() * r)
                }
            })
            .collect()
    }

    #[test]
    fn final_trial_scan_uses_its_index_before_retirement() {
        // 17 dense scans build the index. 63 more decline it. The 64th
        // trial has just one crossing and uses the index it will retire.
        let mut actual: Vec<_> = (0..512)
            .map(|i| {
                let y = i as f64 / 1024.;
                let (a, b) = match i {
                    80 => (3., 4.),
                    81 => (4., 3.),
                    _ => (y, 1. + y),
                };
                Segment {
                    a: Point::new(0., a),
                    b: Point::new(1., b),
                    cuts: vec![0., 1.],
                }
            })
            .collect();
        let mut expected = actual.clone();
        sweep(&mut expected, 1e-9);
        INDEXED_SCANS.set(0);
        intersect(&mut actual, 1e-9, 0).unwrap();
        assert_eq!(INDEXED_SCANS.replace(0), 1);
        assert_eq!(canonical(&actual), canonical(&expected));
        assert!(actual[80].cuts.contains(&0.5));
    }

    #[test]
    fn indexed_intersection_matches_the_x_only_sweep() {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        let mut indexed = 0;
        for round in 0..40 {
            let (mut contours, eps): (Vec<(Vec<Point>, bool)>, f64) = match round % 8 {
                // Round shapes, open and closed.
                0 | 1 => {
                    let v = vec![
                        (
                            blob(
                                &mut state,
                                [7, 64, 257, 1200][round % 4],
                                Point::new(0., 0.),
                                400.,
                            ),
                            true,
                        ),
                        (
                            blob(
                                &mut state,
                                [5, 33, 101, 700][(round + 1) % 4],
                                Point::new(30., -20.),
                                300.,
                            ),
                            true,
                        ),
                        (blob(&mut state, 9, Point::new(0., 0.), 100.), false),
                    ];
                    (v, 1e-9)
                }
                // Wide bars piled on y, with shared edges and micro offsets.
                2 | 3 => {
                    let bars = (0..[64, 400][(round / 8) % 2])
                        .map(|i| {
                            let d = 1e-8 * ((i % 7) as f64 - 3.);
                            (rect(d, i as f64 * 20., 3000., [12., 20.][i % 2]), true)
                        })
                        .collect();
                    (bars, 3e-8)
                }
                // Tall bars in a row.
                4 => (
                    (0..400)
                        .map(|i| (rect(i as f64 * 20., 0., 12., 3000.), true))
                        .collect(),
                    3e-8,
                ),
                // A grid of thin bars: many coincident and collinear edges.
                5 => {
                    let mut v: Vec<(Vec<Point>, bool)> = (0..40)
                        .map(|i| (rect(i as f64 * 50., 0., 2., 2000.), true))
                        .collect();
                    v.extend((0..40).map(|i| (rect(0., i as f64 * 50., 2000., 2.), true)));
                    (v, 1e-8)
                }
                // Long parallel diagonal stripes.
                6 => {
                    let (sin, cos) = (
                        std::f64::consts::FRAC_1_SQRT_2,
                        std::f64::consts::FRAC_1_SQRT_2,
                    );
                    let rotate = |x: f64, y: f64| {
                        Point::new(x * cos - y * sin + 2000., x * sin + y * cos + 2000.)
                    };
                    let v = (0..200)
                        .map(|i| {
                            let y = 12. * i as f64;
                            (
                                vec![
                                    rotate(-1500., y),
                                    rotate(1500., y),
                                    rotate(1500., y + 6.),
                                    rotate(-1500., y + 6.),
                                ],
                                true,
                            )
                        })
                        .collect();
                    (v, 1e-8)
                }
                // Identical contours on top of each other.
                _ => {
                    let v = (0..60).map(|_| (rect(0., 0., 100., 100.), true)).collect();
                    (v, 1e-8)
                }
            };
            if round % 16 == 15 {
                // A non-finite endpoint keeps the sweep for the whole input.
                contours[0].0[3] = Point::new(f64::NAN, contours[0].0[3].y);
            }
            let source = segments(
                &contours
                    .iter()
                    .map(|(p, c)| (p.as_slice(), *c))
                    .collect::<Vec<_>>(),
            );
            let mut expected = source.clone();
            sweep(&mut expected, eps);
            let mut actual = source.clone();
            intersect(&mut actual, eps, 0).unwrap();
            assert_eq!(canonical(&actual), canonical(&expected), "round {round}");
            assert_eq!(
                actual.iter().map(|s| s.cuts.len()).collect::<Vec<_>>(),
                expected.iter().map(|s| s.cuts.len()).collect::<Vec<_>>(),
                "round {round} cut count"
            );
            indexed += INDEXED_SCANS.replace(0);
        }
        assert!(indexed > 1_000, "the y index served {indexed} scans");
    }

    #[test]
    // The reference keeps the two comparison forms the count is built from,
    // so the boundary cases are the implementation's own.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    fn meeting_count_matches_the_pairwise_count() {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        for round in 0..64 {
            let count = [0, 1, 2, 3, 7, 64, 257, 1200][round % 8];
            let spans: Vec<(f64, f64)> = (0..count)
                .map(|i| {
                    let low = unit(&mut state) * 800. - 400.;
                    // Ties, infinite spans and a shared origin: every span
                    // starts no later than it ends, as the callers guarantee.
                    match i % 11 {
                        0 => (low, low),
                        1 => (low, f64::INFINITY),
                        3 => (-10., 0.),
                        _ => (low, low + unit(&mut state) * 50.),
                    }
                })
                .collect();
            let index = Spans::new(count, |i| spans[i]);
            for probe in 0..300 {
                let (mut lo, mut hi) = (
                    unit(&mut state) * 800. - 400.,
                    unit(&mut state) * 800. - 400.,
                );
                if hi < lo {
                    std::mem::swap(&mut lo, &mut hi);
                }
                let (lo, hi, slack) = match probe % 5 {
                    0 => (lo, hi, 0.),
                    1 => (0., unit(&mut state) * 400., 1e-8),
                    2 => (-1., f64::INFINITY, 0.),
                    3 => (lo, hi, 1e-8),
                    _ => (f64::NEG_INFINITY, f64::NEG_INFINITY, 0.),
                };
                let pairwise = spans
                    .iter()
                    .filter(|(low, high)| *low <= hi && !(*high + slack < lo))
                    .count();
                assert_eq!(
                    index.meeting(lo, hi, slack),
                    pairwise,
                    "round {round} probe {probe}"
                );
            }
        }
    }

    #[test]
    fn a_pile_of_wide_bars_no_longer_exceeds_the_intersection_budget() {
        // 3000 bars are the 12000-edge admission limit. Sweeping x only, the
        // 6000 long horizontal edges tested about 45 million pairs.
        let bars: Vec<(Vec<Point>, bool)> = (0..3000)
            .map(|i| (rect(0., i as f64 * 20., 3000., 12.), true))
            .collect();
        let source = segments(
            &bars
                .iter()
                .map(|(p, c)| (p.as_slice(), *c))
                .collect::<Vec<_>>(),
        );
        let mut actual = source.clone();
        let comparisons = intersect(&mut actual, 3e-8, 0).unwrap();
        // Once the index exists each edge meets the other three of its bar;
        // before that the sweep tested pairs of about 16 edges per edge.
        assert!(
            comparisons < super::INTERSECTION_BUDGET / 64,
            "{comparisons} pair tests"
        );
        assert!(INDEXED_SCANS.replace(0) > 10_000);
    }
}

#[cfg(test)]
mod contour_index_tests {
    use super::{
        LineIndex, Operation, Point, Segment, TURN_COMPARISONS, WindingIndex, boolean_with_rules,
        intersect,
    };
    use crate::path::{Contour, area};
    use foldhash::{HashMap, HashMapExt};
    use std::collections::{BTreeMap, BTreeSet};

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

    /// The implementation before the dense index, as it was written: a
    /// `BTreeSet` insert, a `BTreeMap` lookup for the edge and one for the
    /// edges leaving its end, a set lookup per candidate and two map lookups
    /// per comparison, at every step of the walk. Kept as the reference the
    /// indexed walk must reproduce exactly.
    fn boolean_reference(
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
        let weld_tol = eps * 2.;
        intersect(&mut segments, eps, 0)?;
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
        let winding_indices: Vec<WindingIndex> =
            inputs.iter().map(|cs| WindingIndex::new(cs)).collect();
        let input_winding = |i: usize, p: Point| -> i32 {
            let Some((min_x, min_y, max_x, max_y)) = input_bounds[i] else {
                return 0;
            };
            if p.x < min_x || p.x > max_x || p.y < min_y || p.y > max_y {
                return 0;
            }
            winding_indices[i].winding(p)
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
        let mut raw_edges: Vec<(Point, Point)> = Vec::new();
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
                raw_edges.push((a, b));
            }
        }
        // Weld endpoints with a translation-invariant 3x3 spatial neighbor search +
        // union-find rather than axis-aligned grid rounding, which splits shared
        // intersections across half-cell boundaries on micro-offset overlaps.
        let mut endpoints: Vec<Point> = Vec::with_capacity(raw_edges.len() * 2);
        for &(a, b) in &raw_edges {
            endpoints.push(a);
            endpoints.push(b);
        }
        let mut parent: Vec<usize> = (0..endpoints.len()).collect();
        fn uf_find(parent: &mut [usize], mut i: usize) -> usize {
            while parent[i] != i {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            i
        }
        let cell = weld_tol;
        let weld_sq = weld_tol * weld_tol;
        let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::with_capacity(endpoints.len());
        for (i, &p) in endpoints.iter().enumerate() {
            let cx = (p.x / cell).floor() as i64;
            let cy = (p.y / cell).floor() as i64;
            for dx in -1..=1 {
                for dy in -1..=1 {
                    if let Some(bucket) = grid.get(&(cx + dx, cy + dy)) {
                        for &j in bucket {
                            let d = p - endpoints[j];
                            if d.x * d.x + d.y * d.y <= weld_sq {
                                let ra = uf_find(&mut parent, i);
                                let rb = uf_find(&mut parent, j);
                                if ra != rb {
                                    if ra < rb {
                                        parent[rb] = ra;
                                    } else {
                                        parent[ra] = rb;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            grid.entry((cx, cy)).or_default().push(i);
        }
        // Assign deterministic coordinate-sorted keys to welded clusters so contour
        // traversal always starts from the leftmost-lowest vertex (outer contour
        // before inner holes), matching coordinate-ordered graph extraction.
        let mut roots: Vec<(usize, Point)> = Vec::new();
        for i in 0..endpoints.len() {
            if uf_find(&mut parent, i) == i {
                roots.push((i, endpoints[i]));
            }
        }
        roots.sort_by(|a, b| {
            a.1.x
                .total_cmp(&b.1.x)
                .then_with(|| a.1.y.total_cmp(&b.1.y))
                .then_with(|| a.0.cmp(&b.0))
        });
        let mut rank = vec![0usize; endpoints.len()];
        for (r, &(root, _)) in roots.iter().enumerate() {
            rank[root] = r;
        }
        type Key = usize;
        let mut edges: BTreeMap<(Key, Key), (Point, Point)> = BTreeMap::new();
        for (idx, &(a, b)) in raw_edges.iter().enumerate() {
            let ka = rank[uf_find(&mut parent, idx * 2)];
            let kb = rank[uf_find(&mut parent, idx * 2 + 1)];
            if ka == kb {
                continue;
            }
            edges.insert((ka, kb), (a, b));
        }
        // Cancel zero-width slits/hairs whose opposite edges collapsed onto the
        // same welded vertex pair, keeping vertex in-degree == out-degree.
        let pairs: Vec<(Key, Key)> = edges
            .keys()
            .copied()
            .filter(|&(a, b)| a < b && edges.contains_key(&(b, a)))
            .collect();
        for (a, b) in pairs {
            edges.remove(&(a, b));
            edges.remove(&(b, a));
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
                        let aa = (back - (qa.y - pa.y).atan2(qa.x - pa.x))
                            .rem_euclid(std::f64::consts::TAU);
                        let ab = (back - (qb.y - pb.y).atan2(qb.x - pb.x))
                            .rem_euclid(std::f64::consts::TAU);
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

    fn contour(points: Vec<Point>) -> Contour {
        Contour {
            points,
            closed: true,
        }
    }

    /// The bench's regular polygon.
    fn polygon(cx: f64, cy: f64, radius: f64, edges: usize) -> Contour {
        contour(
            (0..edges)
                .map(|i| {
                    let angle = std::f64::consts::TAU * i as f64 / edges as f64;
                    Point::new(cx + angle.cos() * radius, cy + angle.sin() * radius)
                })
                .collect(),
        )
    }

    /// The bench's concentric polygons.
    fn rings(count: usize, edges: usize) -> Vec<Contour> {
        (0..count)
            .map(|ring| polygon(1000., 1000., 40. + 60. * ring as f64, edges))
            .collect()
    }

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Point> {
        vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ]
    }

    /// The bench's bars: wide and flat, piled on y (the stack), or narrow and
    /// tall, in a row (the columns).
    fn bars(count: usize, tall: bool) -> Vec<Contour> {
        (0..count)
            .map(|i| {
                if tall {
                    contour(rect(i as f64 * 20., 0., 12., 3000.))
                } else {
                    contour(rect(0., i as f64 * 20., 3000., 12.))
                }
            })
            .collect()
    }

    /// The bench's stripes, each rotated 45 degrees about the origin so every
    /// edge bounding box overlaps every other one.
    fn stripes(count: usize) -> Vec<Contour> {
        let (cos, sin) = (
            std::f64::consts::FRAC_1_SQRT_2,
            std::f64::consts::FRAC_1_SQRT_2,
        );
        (0..count)
            .map(|i| {
                let y = 12. * i as f64;
                let rotate = |x: f64, y: f64| {
                    Point::new(x * cos - y * sin + 2000., x * sin + y * cos + 2000.)
                };
                contour(vec![
                    rotate(-1500., y),
                    rotate(1500., y),
                    rotate(1500., y + 6.),
                    rotate(-1500., y + 6.),
                ])
            })
            .collect()
    }

    /// A tiled square: a grid, or courses of bricks offset by half a tile, so
    /// edges end on the middle of other edges.
    fn tiling(n: usize, bricks: bool) -> Vec<Contour> {
        (0..n)
            .flat_map(|row| {
                (0..n).map(move |column| {
                    let x = column as f64 * 10. + if bricks && row % 2 == 1 { 5. } else { 0. };
                    contour(rect(x, row as f64 * 10., 10., 10.))
                })
            })
            .collect()
    }

    /// A convex polygon: random angles on an ellipse, in order.
    fn convex(state: &mut u64, count: usize) -> Vec<Point> {
        let mut angles: Vec<f64> = (0..count)
            .map(|_| unit(state) * std::f64::consts::TAU)
            .collect();
        angles.sort_by(f64::total_cmp);
        let (a, b) = (20. + 380. * unit(state), 20. + 380. * unit(state));
        angles
            .iter()
            .map(|&t| Point::new(a * t.cos(), b * t.sin()))
            .collect()
    }

    /// A self-intersecting polygon: points on a circle in a shuffled order.
    fn tangled(state: &mut u64, count: usize) -> Vec<Point> {
        let mut points = polygon(0., 0., 300., count).points;
        for i in (1..points.len()).rev() {
            points.swap(i, (unit(state) * (i + 1) as f64) as usize);
        }
        points
    }

    /// Random points in a square, in random order.
    fn scattered(state: &mut u64, count: usize) -> Vec<Point> {
        (0..count)
            .map(|_| Point::new(unit(state) * 600. - 300., unit(state) * 600. - 300.))
            .collect()
    }

    fn shape(state: &mut u64, kind: usize, count: usize) -> Vec<Point> {
        match kind {
            0 => convex(state, count),
            1 => tangled(state, count),
            _ => scattered(state, count),
        }
    }

    /// The degenerate variants the API still takes: a vertex repeated, a
    /// vertex of the edge it lies on, a step shorter than the length filter,
    /// and the first vertex repeated at the end.
    fn degenerate(points: &[Point], kind: usize) -> Vec<Point> {
        let mut out = Vec::new();
        for (i, &p) in points.iter().enumerate() {
            out.push(p);
            match kind {
                1 if i % 3 == 0 => out.push(p),
                2 if i % 2 == 0 => out.push(p.lerp(points[(i + 1) % points.len()], 0.5)),
                3 if i % 4 == 0 => out.push(Point::new(p.x + 5e-11, p.y)),
                _ => {}
            }
        }
        if kind == 4 {
            out.push(points[0]);
        }
        out
    }

    /// Every shape turned by a random angle and moved to a random origin
    /// together, so the start vertex and the epsilon follow the coordinates.
    fn placed(state: &mut u64, shapes: &[&[Point]]) -> Vec<Vec<Point>> {
        let (sin, cos) = (unit(state) * std::f64::consts::TAU).sin_cos();
        let (dx, dy) = (unit(state) * 2000. - 1000., unit(state) * 2000. - 1000.);
        shapes
            .iter()
            .map(|points| {
                points
                    .iter()
                    .map(|p| Point::new(p.x * cos - p.y * sin + dx, p.x * sin + p.y * cos + dy))
                    .collect()
            })
            .collect()
    }

    /// One operand per shape.
    fn operands(shapes: Vec<Vec<Point>>) -> Vec<Vec<Contour>> {
        shapes
            .into_iter()
            .map(|points| vec![contour(points)])
            .collect()
    }

    /// Every fill rule for one, two or three operands; none first, which is
    /// even-odd throughout.
    fn rules(count: usize) -> Vec<Vec<bool>> {
        let mut out = vec![vec![]];
        if count < 3 {
            for bits in 0..1 << count {
                out.push((0..count).map(|i| (bits >> i) % 2 == 1).collect());
            }
        } else {
            out.push(vec![true, false, true]);
            out.push(vec![false, true, false]);
        }
        out
    }

    /// What the corpus produced, so the ground it covered is asserted too.
    #[derive(Default)]
    struct Tally {
        cases: usize,
        /// Cases both sides rejected.
        errors: usize,
        /// Cases both sides returned without a contour.
        empty: usize,
    }

    /// The first difference: how many contours, which flag, which point.
    fn difference(actual: &[Contour], expected: &[Contour]) -> Option<String> {
        if actual.len() != expected.len() {
            return Some(format!(
                "{} contours against {}",
                actual.len(),
                expected.len()
            ));
        }
        for (c, (a, e)) in actual.iter().zip(expected).enumerate() {
            if a.closed != e.closed {
                return Some(format!(
                    "contour {c} closed {} against {}",
                    a.closed, e.closed
                ));
            }
            if a.points.len() != e.points.len() {
                return Some(format!(
                    "contour {c} has {} points against {}",
                    a.points.len(),
                    e.points.len()
                ));
            }
            for (p, (a, e)) in a.points.iter().zip(&e.points).enumerate() {
                if a.x.to_bits() != e.x.to_bits() || a.y.to_bits() != e.y.to_bits() {
                    return Some(format!(
                        "contour {c} point {p} is ({}, {}) against ({}, {})",
                        a.x, a.y, e.x, e.y
                    ));
                }
            }
        }
        None
    }

    /// One case: the public call against the reference on the same input.
    fn check(
        tally: &mut Tally,
        family: &str,
        inputs: &[Vec<Contour>],
        op: Operation,
        rules: &[bool],
    ) {
        let actual = boolean_with_rules(inputs, op, rules);
        let expected = boolean_reference(inputs, op, rules);
        tally.cases += 1;
        match (&actual, &expected) {
            (Err(a), Err(e)) => {
                tally.errors += 1;
                assert_eq!(a, e, "{family} {op:?} {rules:?}");
            }
            (Ok(a), Ok(e)) => {
                tally.empty += usize::from(a.is_empty());
                if let Some(d) = difference(a, e) {
                    panic!("{family} {op:?} {rules:?}: {d}");
                }
            }
            _ => panic!(
                "{family} {op:?} {rules:?}: {:?} against {:?}",
                actual.as_ref().err(),
                expected.as_ref().err()
            ),
        }
    }

    #[test]
    fn indexed_contours_match_the_tree_walk_bitwise() {
        let mut state = 0x1225_1223_2026_1223u64;
        let mut tally = Tally::default();
        TURN_COMPARISONS.replace(0);
        let all = [
            Operation::Union,
            Operation::Subtract,
            Operation::Intersect,
            Operation::Exclude,
            Operation::CompoundNonzero,
            Operation::CompoundEvenodd,
        ];
        // The bench's workloads across sizes, one operand as the bench calls
        // them.
        for count in [1, 2, 3, 8] {
            for edges in [5, 16, 64, 180, 720] {
                for op in all {
                    check(&mut tally, "rings", &[rings(count, edges)], op, &[]);
                }
            }
        }
        for (family, tall) in [("stack", false), ("columns", true)] {
            for count in [1, 2, 5, 25, 150, 300] {
                for op in all {
                    check(&mut tally, family, &[bars(count, tall)], op, &[]);
                }
            }
        }
        for count in [1, 2, 5, 25, 100, 300] {
            for op in all {
                check(&mut tally, "stripes", &[stripes(count)], op, &[]);
            }
        }
        for op in all {
            check(&mut tally, "stack", &[bars(1500, false)], op, &[]);
        }
        // The bench's pair, the two polygons in one operand and in two.
        for k in 0..8 {
            let a = polygon(200., 200., 150., 128);
            let b = polygon(
                290. + 37.25 * f64::from(k),
                260. - 19.5 * f64::from(k),
                110.,
                128,
            );
            for op in all {
                check(
                    &mut tally,
                    "pair in one operand",
                    &[vec![a.clone(), b.clone()]],
                    op,
                    &[],
                );
            }
            for rules in rules(2) {
                for op in all {
                    check(
                        &mut tally,
                        "pair",
                        &[vec![a.clone()], vec![b.clone()]],
                        op,
                        &rules,
                    );
                }
            }
        }
        // Squares tiled in a grid and as bricks, in one operand and one
        // operand per square.
        for n in [2, 3, 4, 6] {
            for bricks in [false, true] {
                for op in all {
                    check(&mut tally, "tiling", &[tiling(n, bricks)], op, &[]);
                }
            }
        }
        for n in [2, 3] {
            for bricks in [false, true] {
                for rules in [vec![], vec![false; n * n]] {
                    let inputs: Vec<Vec<Contour>> =
                        tiling(n, bricks).into_iter().map(|c| vec![c]).collect();
                    for op in all {
                        check(
                            &mut tally,
                            "tiling, one operand per square",
                            &inputs,
                            op,
                            &rules,
                        );
                    }
                }
            }
        }
        // The admission limit on both sides, and inputs without an edge.
        for op in all {
            check(&mut tally, "at the limit", &[rings(1, 12_000)], op, &[]);
            check(&mut tally, "over the limit", &[rings(1, 12_001)], op, &[]);
            check(&mut tally, "no operand", &[], op, &[]);
            check(&mut tally, "no contour", &[vec![]], op, &[]);
            check(
                &mut tally,
                "empty contour",
                &[vec![contour(vec![])]],
                op,
                &[],
            );
            check(
                &mut tally,
                "one vertex",
                &[vec![contour(vec![Point::new(3., 4.)])]],
                op,
                &[],
            );
            check(
                &mut tally,
                "two vertices",
                &[vec![contour(vec![
                    Point::new(3., 4.),
                    Point::new(30., 40.),
                ])]],
                op,
                &[],
            );
            check(
                &mut tally,
                "open contour",
                &[vec![Contour {
                    points: rect(0., 0., 10., 10.),
                    closed: false,
                }]],
                op,
                &[],
            );
            check(
                &mut tally,
                "zero area",
                &[vec![contour(
                    (0..8).map(|i| Point::new(i as f64 * 10., 5.)).collect(),
                )]],
                op,
                &[],
            );
        }
        // Sizes and vertices the API takes but cannot measure: beyond every
        // epsilon, below it, and not finite.
        for op in all {
            for p in [
                Point::new(f64::INFINITY, 0.),
                Point::new(f64::NEG_INFINITY, 5.),
                Point::new(f64::NAN, 7.),
            ] {
                let mut points = rect(0., 0., 10., 10.);
                points[2] = p;
                check(
                    &mut tally,
                    "non-finite vertex",
                    &[vec![contour(points)]],
                    op,
                    &[],
                );
            }
            check(
                &mut tally,
                "astronomic",
                &[vec![contour(rect(0., 0., 1e300, 1e300))]],
                op,
                &[],
            );
            check(
                &mut tally,
                "below the epsilon",
                &[vec![contour(rect(0., 0., 1e-9, 1e-9))]],
                op,
                &[],
            );
        }
        // The micro-offset sweep of the regression above, at every origin and
        // under every operation.
        for origin in [0.0, 17.3456789, 512.0, -333.777] {
            for k in -12..=12 {
                let delta = 1e-8 * f64::from(k);
                let a = contour(rect(origin, origin, 100., 100.));
                let b = contour(rect(origin + delta, origin + delta, 100., 100.));
                for op in all {
                    check(
                        &mut tally,
                        "micro offset",
                        &[vec![a.clone()], vec![b.clone()]],
                        op,
                        &[],
                    );
                }
            }
        }
        // One random polygon: convex, self-intersecting or scattered, plain and
        // in every degenerate variant.
        for round in 0..48 {
            let count = [3, 4, 5, 8, 13, 21, 40][round % 7];
            for kind in 0..3 {
                let base = shape(&mut state, kind, count);
                for variant in 0..5 {
                    let points = placed(&mut state, &[&degenerate(&base, variant)]).remove(0);
                    let inputs = vec![vec![contour(points)]];
                    for rules in rules(1) {
                        for op in all {
                            check(
                                &mut tally,
                                &format!("single {round}/{kind}/{variant}"),
                                &inputs,
                                op,
                                &rules,
                            );
                        }
                    }
                }
            }
        }
        // Two polygons: nested, overlapping, identical, a micro offset, apart;
        // in two operands and in one.
        for round in 0..36 {
            let count = [3, 4, 6, 9, 14, 25][round % 6];
            let a = shape(&mut state, round % 3, count);
            let b = match round % 5 {
                0 => a.iter().map(|p| Point::new(p.x * 0.5, p.y * 0.5)).collect(),
                1 => a
                    .iter()
                    .map(|p| Point::new(p.x + 150., p.y * -0.75))
                    .collect(),
                2 => a.clone(),
                3 => a
                    .iter()
                    .map(|p| Point::new(p.x + 1e-8, p.y - 1e-8))
                    .collect(),
                _ => a
                    .iter()
                    .map(|p| Point::new(p.x + 2000., p.y + 2000.))
                    .collect(),
            };
            let shapes = placed(&mut state, &[&a, &b]);
            let one = vec![shapes.iter().map(|p| contour(p.clone())).collect()];
            for op in all {
                check(
                    &mut tally,
                    &format!("two in one operand {round}"),
                    &one,
                    op,
                    &[],
                );
            }
            let inputs = operands(shapes);
            for rules in rules(2) {
                for op in all {
                    check(&mut tally, &format!("two {round}"), &inputs, op, &rules);
                }
            }
        }
        // Rectangles with a whole side in common, part of one, a corner, a
        // half with collinear sides, and a hair beside the side.
        for round in 0..24 {
            let (w, h) = (60. + 90. * unit(&mut state), 40. + 70. * unit(&mut state));
            let (w2, h2) = (30. + 120. * unit(&mut state), 25. + 80. * unit(&mut state));
            let e = h * unit(&mut state);
            let a = rect(0., 0., w, h);
            for b in [
                rect(w, 0., w2, h),
                rect(w, e, w2, h2),
                rect(w, h, w2, h2),
                rect(w / 2., 0., w2, h),
                rect(w, -h2, w2, h2 + h),
                rect(w + 1e-8, 0., w2, h),
            ] {
                let inputs = operands(placed(&mut state, &[&a, &b]));
                for rules in rules(2) {
                    for op in all {
                        check(
                            &mut tally,
                            &format!("shared side {round}"),
                            &inputs,
                            op,
                            &rules,
                        );
                    }
                }
            }
        }
        // Three polygons under the compound rules.
        for round in 0..16 {
            let count = [3, 5, 9, 14][round % 4];
            let a = shape(&mut state, round % 3, count);
            let b = shape(&mut state, (round + 1) % 3, count);
            let c = shape(&mut state, (round + 2) % 3, count);
            let inputs = operands(placed(&mut state, &[&a, &b, &c]));
            for rules in rules(3) {
                for op in all {
                    check(&mut tally, &format!("three {round}"), &inputs, op, &rules);
                }
            }
        }
        let turns = TURN_COMPARISONS.replace(0);
        eprintln!(
            "cases={} errors={} empty={} turns={turns}",
            tally.cases, tally.errors, tally.empty
        );
        // The corpus is fixed, so its size is what the verification records.
        assert_eq!(tally.cases, 20_166, "cases in the corpus");
        assert!(
            turns > 10_000,
            "{turns} turns were compared; the corpus no longer reaches a junction"
        );
        assert!(tally.errors > 0, "no case was rejected on both sides");
        assert!(tally.empty > 0, "no case returned without a contour");
    }
}
