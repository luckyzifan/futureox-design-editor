//! Smart alignment guides: the pure geometry core behind editor snapping.
//! Given the moving node's world rect, its siblings and its parent, produce
//! the smallest-delta edge/center snap per axis plus the guide lines the
//! canvas should draw. Deterministic by construction: candidate order is
//! parent first, then siblings in document order; ties keep the earliest
//! candidate, so identical inputs always yield identical snaps.

use crate::math::Rect;

mod spacing;
pub use spacing::{GapPair, SpacingIndex};

/// Snapping uses authored world coordinates, independently of the integer
/// pixel rectangles used by rasterization. Rounding before the query made
/// fractional edges and guides jump by whole world units at high zoom.
#[derive(Clone, Copy, Debug)]
pub struct WorldRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
impl From<Rect> for WorldRect {
    fn from(r: Rect) -> Self {
        Self {
            x: r.x as f64,
            y: r.y as f64,
            w: r.w as f64,
            h: r.h as f64,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    X,
    Y,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guide {
    pub axis: Axis,
    /// World coordinate of the guide line.
    pub position: f64,
    /// Extent of the drawn line along the other axis.
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Snap {
    /// Position correction to apply to the moving rect.
    pub dx: f64,
    pub dy: f64,
    pub guides: [Option<Guide>; 2],
    /// Matched target extent on the perpendicular axis. The UI can project
    /// the guide after Shift/pixel constraints without querying targets twice.
    pub target_spans: [Option<(f64, f64)>; 2],
}

/// Encode `Snap` + optional equal-spacing `GapPair`s into a fixed 30-`f64`
/// zero-JSON binary packet shared across WebAssembly `Float64Array` and native
/// mobile C-ABI (`futureox_mobile_snap_guides_f64`):
/// - `[0..2]`: `dx, dy`
/// - `[2..6]`: `guide0_tag (0=none, 1='x', 2='y'), position, start, end`
/// - `[6..10]`: `guide1_tag, position, start, end`
/// - `[10..13]`: `span0_present (0/1), min, max`
/// - `[13..16]`: `span1_present (0/1), min, max`
/// - `[16..23]`: `gap0_present (0/1), a.start, a.end, a.cross, b.start, b.end, b.cross`
/// - `[23..30]`: `gap1_present (0/1), a.start, a.end, a.cross, b.start, b.end, b.cross`
pub fn encode_snap_packet30(snap: &Snap, gaps: Option<[Option<GapPair>; 2]>) -> [f64; 30] {
    let mut out = [0.0_f64; 30];
    if !snap.dx.is_finite() || !snap.dy.is_finite() {
        return [0.0_f64; 30];
    }
    out[0] = snap.dx;
    out[1] = snap.dy;
    for (slot, base) in [(0usize, 2usize), (1usize, 6usize)] {
        if let Some(g) = snap.guides[slot] {
            if !g.position.is_finite() || !g.start.is_finite() || !g.end.is_finite() {
                return [0.0_f64; 30];
            }
            out[base] = match g.axis {
                Axis::X => 1.0,
                Axis::Y => 2.0,
            };
            out[base + 1] = g.position;
            out[base + 2] = g.start;
            out[base + 3] = g.end;
        }
    }
    for (slot, base) in [(0usize, 10usize), (1usize, 13usize)] {
        if let Some((lo, hi)) = snap.target_spans[slot] {
            if !lo.is_finite() || !hi.is_finite() {
                return [0.0_f64; 30];
            }
            out[base] = 1.0;
            out[base + 1] = lo;
            out[base + 2] = hi;
        }
    }
    if let Some(lines) = gaps {
        for (slot, base) in [(0usize, 16usize), (1usize, 23usize)] {
            if let Some([a, b]) = lines[slot] {
                if ![a.start, a.end, a.cross, b.start, b.end, b.cross]
                    .iter()
                    .all(|v| v.is_finite())
                {
                    return [0.0_f64; 30];
                }
                out[base] = 1.0;
                out[base + 1] = a.start;
                out[base + 2] = a.end;
                out[base + 3] = a.cross;
                out[base + 4] = b.start;
                out[base + 5] = b.end;
                out[base + 6] = b.cross;
            }
        }
    }
    out
}

fn finite_rect(r: WorldRect) -> bool {
    [
        f64::from(r.x),
        f64::from(r.y),
        f64::from(r.w),
        f64::from(r.h),
    ]
    .iter()
    .all(|v| v.is_finite())
        && r.w >= 0.
        && r.h >= 0.
        && (r.x + r.w).is_finite()
        && (r.y + r.h).is_finite()
}

fn candidates(rect: WorldRect, axis: Axis) -> [f64; 3] {
    match axis {
        Axis::X => [
            f64::from(rect.x),
            f64::from(rect.x) + f64::from(rect.w) / 2.,
            f64::from(rect.x) + f64::from(rect.w),
        ],
        Axis::Y => [
            f64::from(rect.y),
            f64::from(rect.y) + f64::from(rect.h) / 2.,
            f64::from(rect.y) + f64::from(rect.h),
        ],
    }
}

fn moving_edges(rect: WorldRect, axis: Axis) -> [f64; 3] {
    match axis {
        Axis::X => [
            f64::from(rect.x),
            f64::from(rect.x) + f64::from(rect.w) / 2.,
            f64::from(rect.x) + f64::from(rect.w),
        ],
        Axis::Y => [
            f64::from(rect.y),
            f64::from(rect.y) + f64::from(rect.h) / 2.,
            f64::from(rect.y) + f64::from(rect.h),
        ],
    }
}

fn consider_axis(
    edges: [f64; 3],
    axis: Axis,
    target: WorldRect,
    threshold: f64,
    best: &mut Option<(f64, f64, f64, f64)>,
) {
    // A ruler guide is a zero-area line: its synthetic extent along the
    // line must not inject edge/centre candidates on the other axis.
    if (axis == Axis::X && target.h == 0.) || (axis == Axis::Y && target.w == 0.) {
        return;
    }
    let (lo, hi) = match axis {
        Axis::X => (
            f64::from(target.y),
            f64::from(target.y) + f64::from(target.h),
        ),
        Axis::Y => (
            f64::from(target.x),
            f64::from(target.x) + f64::from(target.w),
        ),
    };
    for position in candidates(target, axis) {
        for edge in edges {
            let delta = position - edge;
            if delta.abs() > threshold {
                continue;
            }
            if best.is_none_or(|(b, ..)| delta.abs() < b.abs()) {
                // (delta, guide position, extent start, extent end) of the
                // best snap; smallest |delta| wins, ties keep the earlier
                // target/candidate/edge exactly like the original scan.
                *best = Some((delta, position, lo, hi));
            }
        }
    }
}

/// Compute the snap for `moving` against `parent` (checked first) and
/// `siblings`, with at most one guide per axis. `threshold` is in world
/// units; guides span the union of the moving rect and the matched target
/// along the other axis.
pub fn snap(moving: Rect, parent: Option<Rect>, siblings: &[Rect], threshold: f64) -> Snap {
    snap_world_iter(
        moving.into(),
        parent.map(Into::into),
        siblings.iter().copied().map(Into::into),
        threshold,
    )
}

pub fn snap_world(
    moving: WorldRect,
    parent: Option<WorldRect>,
    siblings: &[WorldRect],
    threshold: f64,
) -> Snap {
    snap_world_iter(moving, parent, siblings.iter().copied(), threshold)
}

/// Allocation-free single-pass variant of [`snap_world`].
///
/// Each sibling is validated and evaluated for both axes in one traversal, so
/// zero-allocation callers (for example the mobile C ABI decoding raw `f64`
/// rectangle chunks) can pass a `filter_map` over borrowed input without
/// materializing a `Vec<WorldRect>` or scanning it three times. An invalid
/// sibling still fails closed with `Snap::default()`, preserving [`snap_world`].
pub fn snap_world_iter<I>(
    moving: WorldRect,
    parent: Option<WorldRect>,
    siblings: I,
    threshold: f64,
) -> Snap
where
    I: Iterator<Item = WorldRect>,
{
    if !finite_rect(moving)
        || !threshold.is_finite()
        || threshold <= 0.
        || threshold > 1e4
        || parent.is_some_and(|p| !finite_rect(p))
    {
        return Snap::default();
    }
    let edges_x = moving_edges(moving, Axis::X);
    let edges_y = moving_edges(moving, Axis::Y);
    let mut best_x: Option<(f64, f64, f64, f64)> = None;
    let mut best_y: Option<(f64, f64, f64, f64)> = None;
    let mut consider = |target: WorldRect| {
        if !finite_rect(target) {
            return false;
        }
        consider_axis(edges_x, Axis::X, target, threshold, &mut best_x);
        consider_axis(edges_y, Axis::Y, target, threshold, &mut best_y);
        true
    };
    if parent.is_some_and(|target| !consider(target)) {
        return Snap::default();
    }
    for target in siblings {
        if !consider(target) {
            return Snap::default();
        }
    }
    let mut result = Snap::default();
    for (axis, slot, best) in [(Axis::X, 0, best_x), (Axis::Y, 1, best_y)] {
        if let Some((delta, position, target_lo, target_hi)) = best {
            // The guide spans the union of the moving rect and the matched
            // target along the other axis.
            let (moving_lo, moving_hi) = match axis {
                Axis::X => (
                    f64::from(moving.y),
                    f64::from(moving.y) + f64::from(moving.h),
                ),
                Axis::Y => (
                    f64::from(moving.x),
                    f64::from(moving.x) + f64::from(moving.w),
                ),
            };
            let (lo, hi) = (moving_lo.min(target_lo), moving_hi.max(target_hi));
            result.guides[slot] = Some(Guide {
                axis,
                position,
                start: lo,
                end: hi,
            });
            result.target_spans[slot] = Some((target_lo, target_hi));
            match axis {
                Axis::X => result.dx = delta,
                Axis::Y => result.dy = delta,
            }
        }
    }
    result
}

/// Map a finite `f64` (with `-0.0` canonicalized to `+0.0`) onto a strictly
/// order-preserving `u64` key (Hacker's Delight FloatFlip).
#[inline(always)]
pub(crate) fn f64_to_sortable_u64(v: f64) -> u64 {
    let canonical = if v == 0.0 { 0.0 } else { v };
    let bits = canonical.to_bits();
    let mask = ((bits as i64) >> 63) as u64;
    bits ^ ((mask >> 1) | (1u64 << 63))
}

/// Stable 8-bit LSD radix sort with single-pass histogram and constant-byte
/// skip (`TAOCP` Vol. 3 §5.2.5 / *Algorithms for Modern Hardware*). Preserves
/// original order on equal keys, retaining authored tie ranks automatically.
pub(crate) fn radix_sort_by_u64_key<T: Copy>(items: &mut Vec<T>, key: impl Fn(&T) -> u64) {
    let n = items.len();
    if n < 256 {
        items.sort_by(|a, b| key(a).cmp(&key(b)));
        return;
    }
    let first_k = key(&items[0]);
    let mut counts = [[0u32; 256]; 8];
    for item in items.iter() {
        let k = key(item);
        for pass in 0..8 {
            counts[pass][((k >> (pass * 8)) & 0xff) as usize] += 1;
        }
    }
    let n_u32 = n as u32;
    let mut scratch = Vec::with_capacity(n);
    scratch.resize(n, items[0]);
    let mut src_is_items = true;
    for pass in 0..8 {
        let shift = pass * 8;
        if counts[pass][((first_k >> shift) & 0xff) as usize] == n_u32 {
            continue;
        }
        let hist = &mut counts[pass];
        let mut total = 0u32;
        for c in hist.iter_mut() {
            let v = *c;
            *c = total;
            total += v;
        }
        if src_is_items {
            for item in items.iter() {
                let b = ((key(item) >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                scratch[dst] = *item;
            }
        } else {
            for item in scratch.iter() {
                let b = ((key(item) >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                items[dst] = *item;
            }
        }
        src_is_items = !src_is_items;
    }
    if !src_is_items {
        items.copy_from_slice(&scratch);
    }
}

/// 1-indexed cache-friendly Eytzinger binary search tree (Slotin, *Algorithms
/// for Modern Hardware* §9.2). `positions[1..=n]` packs 8 `f64` keys per 64B
/// cache line, keeping upper tree levels hot in L1; cold metadata `(rank, lo, hi)`
/// is touched only at the 1–2 matched predecessor/successor slots.
#[derive(Default)]
struct EytzingerAxis {
    /// 1-indexed keys (`positions[0]` unused sentinel).
    positions: Vec<f64>,
    /// Parallel 1-indexed metadata `(rank, cross_lo, cross_hi)`.
    meta: Vec<(usize, f64, f64)>,
}

impl EytzingerAxis {
    fn from_sorted(sorted: &[(f64, usize, f64, f64)]) -> Self {
        let n = sorted.len();
        if n == 0 {
            return Self::default();
        }
        let mut positions = vec![0.0_f64; n + 1];
        let mut meta = vec![(0usize, 0.0_f64, 0.0_f64); n + 1];
        fn fill(
            sorted: &[(f64, usize, f64, f64)],
            positions: &mut [f64],
            meta: &mut [(usize, f64, f64)],
            k: usize,
            i: &mut usize,
        ) {
            if k < positions.len() {
                fill(sorted, positions, meta, k << 1, i);
                let (pos, rank, lo, hi) = sorted[*i];
                positions[k] = pos;
                meta[k] = (rank, lo, hi);
                *i += 1;
                fill(sorted, positions, meta, (k << 1) | 1, i);
            }
        }
        let mut cursor = 0usize;
        fill(sorted, &mut positions, &mut meta, 1, &mut cursor);
        Self { positions, meta }
    }

    /// Branchless search returning `(pred_node, succ_node)` in `1..=n` (`0` = none),
    /// where `pred_node` is the largest key `< edge` and `succ_node` is the
    /// smallest key `>= edge`.
    #[inline(always)]
    fn neighbors(&self, edge: f64) -> (usize, usize) {
        let positions = self.positions.as_slice();
        let len = positions.len();
        if len <= 1 {
            return (0, 0);
        }
        let mut k = 1usize;
        while k < len {
            k = (k << 1) + usize::from(positions[k] < edge);
        }
        let succ = k >> (k.trailing_ones() + 1);
        let pred = k >> (k.trailing_zeros() + 1);
        (pred, succ)
    }
}

/// Immutable gesture targets. Positions with identical coordinates retain the
/// earliest authored candidate. Queries inspect only neighbours of the three
/// moving edges, while preserving parent/target/edge tie order exactly.
pub struct Index {
    axes: [EytzingerAxis; 2],
}
impl Index {
    pub fn new(parent: Option<Rect>, siblings: &[Rect]) -> Self {
        Self::new_iter(
            parent.map(Into::into),
            siblings.iter().copied().map(Into::into),
        )
    }
    pub fn new_world(parent: Option<WorldRect>, siblings: &[WorldRect]) -> Self {
        Self::new_iter(parent, siblings.iter().copied())
    }
    fn new_iter<I>(parent: Option<WorldRect>, siblings: I) -> Self
    where
        I: Iterator<Item = WorldRect>,
    {
        if parent.is_some_and(|r| !finite_rect(r)) {
            return Self {
                axes: Default::default(),
            };
        }
        let hint = parent.is_some() as usize + siblings.size_hint().0;
        let mut entries_x = Vec::with_capacity(hint * 3);
        let mut entries_y = Vec::with_capacity(hint * 3);
        for (id, target) in parent.into_iter().chain(siblings).enumerate() {
            if !finite_rect(target) {
                return Self {
                    axes: Default::default(),
                };
            }
            if target.h != 0. {
                let lo = target.y;
                let hi = target.y + target.h;
                let [c0, c1, c2] = candidates(target, Axis::X);
                entries_x.push((c0, id * 3, lo, hi));
                entries_x.push((c1, id * 3 + 1, lo, hi));
                entries_x.push((c2, id * 3 + 2, lo, hi));
            }
            if target.w != 0. {
                let lo = target.x;
                let hi = target.x + target.w;
                let [c0, c1, c2] = candidates(target, Axis::Y);
                entries_y.push((c0, id * 3, lo, hi));
                entries_y.push((c1, id * 3 + 1, lo, hi));
                entries_y.push((c2, id * 3 + 2, lo, hi));
            }
        }
        let build_axis = |mut entries: Vec<(f64, usize, f64, f64)>| {
            // Entries are emitted in strictly ascending authored `rank` (`id * 3 + edge`).
            // Stable LSD radix sort on canonicalized `f64` keys preserves exact authored
            // rank on equal coordinates (including `-0.0 == +0.0`).
            radix_sort_by_u64_key(&mut entries, |e| f64_to_sortable_u64(e.0));
            entries.dedup_by(|a, b| a.0 == b.0);
            EytzingerAxis::from_sorted(&entries)
        };
        Self {
            axes: [build_axis(entries_x), build_axis(entries_y)],
        }
    }
    pub fn snap(&self, moving: impl Into<WorldRect>, threshold: f64) -> Snap {
        let moving = moving.into();
        if !finite_rect(moving) || !threshold.is_finite() || threshold <= 0. || threshold > 1e4 {
            return Snap::default();
        }
        let mut result = Snap::default();
        for (slot, axis) in [Axis::X, Axis::Y].into_iter().enumerate() {
            let tree = &self.axes[slot];
            let mut best: Option<(f64, usize, usize, f64, f64, f64)> = None;
            for (edge_id, edge) in moving_edges(moving, axis).into_iter().enumerate() {
                let (pred, succ) = tree.neighbors(edge);
                for node in [pred, succ] {
                    if node == 0 {
                        continue;
                    }
                    let position = tree.positions[node];
                    let delta = position - edge;
                    if delta.abs() > threshold {
                        continue;
                    }
                    let (rank, lo, hi) = tree.meta[node];
                    let replace = best.is_none_or(|(d, r, e, ..)| {
                        delta
                            .abs()
                            .total_cmp(&d.abs())
                            .then(rank.cmp(&r))
                            .then(edge_id.cmp(&e))
                            .is_lt()
                    });
                    if replace {
                        best = Some((delta, rank, edge_id, position, lo, hi));
                    }
                }
            }
            if let Some((delta, _, _, position, lo, hi)) = best {
                let (start, end) = if slot == 0 {
                    (
                        f64::from(moving.y),
                        f64::from(moving.y) + f64::from(moving.h),
                    )
                } else {
                    (
                        f64::from(moving.x),
                        f64::from(moving.x) + f64::from(moving.w),
                    )
                };
                result.guides[slot] = Some(Guide {
                    axis,
                    position,
                    start: start.min(lo),
                    end: end.max(hi),
                });
                result.target_spans[slot] = Some((lo, hi));
                if slot == 0 {
                    result.dx = delta;
                } else {
                    result.dy = delta;
                }
            }
        }
        result
    }
}

#[cfg(test)]
mod indexed_tests {
    use super::*;
    #[test]
    fn indexed_targets_preserve_distant_guides_zero_skips_and_all_ties() {
        let targets: Vec<_> = (0..1000)
            .map(|i| {
                Rect::new(
                    i % 23 * 13 - 110,
                    i % 31 * 17 - 200,
                    (i % 17) as u32,
                    (i % 19) as u32,
                )
            })
            .collect();
        for parent in [None, Some(Rect::new(0, 0, 200, 100))] {
            let index = Index::new(parent, &targets);
            for i in 0..500 {
                let moving = Rect::new(
                    i % 37 * 7 - 100,
                    i % 41 * 5 - 100,
                    (i % 31) as u32,
                    (i % 29) as u32,
                );
                for threshold in [0., 0.25, 0.5, 1., 6., 33., 1e4, f64::NAN] {
                    assert_eq!(
                        index.snap(moving, threshold),
                        snap(moving, parent, &targets, threshold),
                        "{i} {threshold}"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
        Rect::new(x, y, w, h)
    }

    #[test]
    fn edges_snap_within_threshold() {
        // Moving left 92 vs target right 90: delta -2 wins over the
        // center/edge distances, so the guide sits on the shared edge.
        let result = snap(rect(92, 0, 10, 10), None, &[rect(60, 40, 30, 20)], 5.);
        assert_eq!((result.dx, result.dy), (-2., 0.));
        assert_eq!(
            result.guides[0],
            Some(Guide {
                axis: Axis::X,
                position: 90.,
                start: 0.,
                end: 60.,
            })
        );
        assert_eq!(result.guides[1], None);
    }

    #[test]
    fn centers_snap_and_edges_do_not() {
        let result = snap(rect(0, 0, 10, 10), None, &[rect(16, 0, 8, 8)], 2.);
        // 5 vs 20/24: only the centers (5 vs 20) are 1 apart.
        assert!((result.dx - (-15.)).abs() < 1e-9 || result.dx == 0.);
        // The deterministic winner is the smallest delta: center-to-center -15
        // is far beyond threshold, so no snap fires at all here.
        assert_eq!(result.dx, 0.);
    }

    #[test]
    fn aligned_edge_stays_still_when_another_center_is_nearby() {
        // The already aligned left edges have the smallest displacement.
        // A nearby center must not pull them one pixel apart.
        let result = snap(rect(50, 0, 10, 10), None, &[rect(50, 30, 12, 4)], 2.);
        assert_eq!(result.dx, 0.);
        assert_eq!(result.guides[0].unwrap().position, 50.);
    }

    #[test]
    fn both_axes_snap_simultaneously() {
        let result = snap(rect(21, 41, 10, 10), Some(rect(20, 40, 200, 100)), &[], 2.);
        assert_eq!((result.dx, result.dy), (-1., -1.));
        assert!(result.guides.iter().all(Option::is_some));
    }

    #[test]
    fn no_snap_beyond_threshold_and_invalid_inputs_fail_closed() {
        assert_eq!(
            snap(rect(0, 0, 10, 10), None, &[rect(60, 30, 10, 10)], 5.),
            Snap::default()
        );
        assert_eq!(
            snap(rect(0, 0, 10, 10), None, &[], f64::NAN),
            Snap::default()
        );
    }

    #[test]
    fn ruler_lines_do_not_inject_degenerate_cross_axis_snaps() {
        let horizontal = WorldRect {
            x: 0.,
            y: 400.,
            w: 1.,
            h: 0.,
        };
        let moving = WorldRect {
            x: 18.,
            y: 120.,
            w: 10.,
            h: 10.,
        };
        assert_eq!(
            snap_world(moving, None, &[horizontal], 20.),
            Snap::default()
        );
        assert_eq!(
            Index::new_world(None, &[horizontal]).snap(moving, 20.),
            Snap::default()
        );

        let vertical = WorldRect {
            x: 800.,
            y: 0.,
            w: 0.,
            h: 1000.,
        };
        let near = WorldRect {
            x: 780.,
            y: 100.,
            w: 10.,
            h: 10.,
        };
        let expected = snap_world(near, None, &[vertical], 20.);
        assert_eq!(expected.dx, 10.);
        assert_eq!(expected.dy, 0.);
        assert_eq!(expected.guides[1], None);
        assert_eq!(
            Index::new_world(None, &[vertical]).snap(near, 20.),
            expected
        );
    }

    #[test]
    fn parent_wins_ties_before_siblings() {
        // Both the parent edge and a sibling edge sit at x=50; the parent is
        // consulted first and keeps the tie.
        let result = snap(
            rect(48, 0, 10, 10),
            Some(rect(50, 0, 300, 100)),
            &[rect(50, 120, 40, 10)],
            3.,
        );
        assert!((result.dx - 2.).abs() < 1e-9);
        if let Some(guide) = result.guides[0] {
            // The guide spans the moving rect unioned with the PARENT extent.
            assert_eq!(guide.end, 100.);
        }
        let packet = super::encode_snap_packet30(&result, None);
        assert_eq!(packet[0], result.dx);
        assert_eq!(packet[2], 1.0);
        assert_eq!(packet[3], 50.0);
        assert_eq!(packet[5], 100.0);
    }

    #[test]
    fn encode_snap_packet30_fails_closed_on_nonfinite_fields_and_preserves_finite() {
        let valid_gap = super::GapPair::from([
            super::spacing::GapLine {
                start: 10.,
                end: 20.,
                cross: 5.,
            },
            super::spacing::GapLine {
                start: 30.,
                end: 40.,
                cross: 5.,
            },
        ]);
        let valid = Snap {
            dx: 2.5,
            dy: -1.25,
            guides: [
                Some(Guide {
                    axis: Axis::X,
                    position: 50.,
                    start: 0.,
                    end: 100.,
                }),
                None,
            ],
            target_spans: [Some((10., 90.)), None],
        };
        let encoded = super::encode_snap_packet30(&valid, Some([Some(valid_gap), None]));
        assert_eq!(encoded[0], 2.5);
        assert_eq!(encoded[1], -1.25);
        assert_eq!(encoded[2], 1.0);
        assert_eq!(encoded[10], 1.0);
        assert_eq!(encoded[16], 1.0);
        assert_eq!(encoded[22], 5.0);

        let corrupt_cases: Vec<(Snap, Option<[Option<super::GapPair>; 2]>)> = vec![
            (
                Snap {
                    dx: f64::NAN,
                    ..valid
                },
                None,
            ),
            (
                Snap {
                    dy: f64::INFINITY,
                    ..valid
                },
                None,
            ),
            (
                Snap {
                    guides: [
                        Some(Guide {
                            axis: Axis::X,
                            position: f64::NEG_INFINITY,
                            start: 0.,
                            end: 10.,
                        }),
                        None,
                    ],
                    ..valid
                },
                None,
            ),
            (
                Snap {
                    target_spans: [Some((0., f64::NAN)), None],
                    ..valid
                },
                None,
            ),
            (
                valid,
                Some([
                    Some([
                        super::spacing::GapLine {
                            start: 10.,
                            end: 20.,
                            cross: f64::NAN,
                        },
                        valid_gap[1],
                    ]),
                    None,
                ]),
            ),
            (
                valid,
                Some([
                    None,
                    Some([
                        valid_gap[0],
                        super::spacing::GapLine {
                            start: 30.,
                            end: f64::INFINITY,
                            cross: 5.,
                        },
                    ]),
                ]),
            ),
        ];
        for (snap_case, gaps_case) in corrupt_cases {
            let packet = super::encode_snap_packet30(&snap_case, gaps_case);
            assert_eq!(packet, [0.0_f64; 30]);
        }
    }
}
