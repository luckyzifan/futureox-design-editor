//! `NodeId(u32)` String Interning, contiguous `SceneHotSoA`, and Hardware-SIMD
//! Morton Z-Order Two-Level Flat LBVH (`FlatLbvh` / `TwoLevelLbvh`).
//!
//! Compresses hot spatial/tree columns out of ~400-byte heap-chased `Node` records
//! into contiguous SoA vectors and 32-byte flat LBVH branch records (`2` nodes per
//! cache line), replacing `String` key comparisons with single `u32` register
//! comparisons and accelerating leaf culling with `AVX2` (8-way) / `NEON` / `SSE2`
//! / `wasm32::v128` (4-way) SIMD.
//!
//! Conservative exactness contract (`AGENTS.md` Rule 1):
//! - Double-precision `f64` world bounds are outward-rounded (`next_down` on minima,
//!   `next_up` on maxima) when projected to `f32` SoA lanes, so conversion never
//!   shrinks a node's optical support by even 0.5 ULP.
//! - Unknown / non-finite optical bounds (`NaN` / `Infinity`) are parked in an
//!   unconditional survivor list and are never culled.

mod root_columns;
use foldhash::{HashMap, HashMapExt};
use futureox_design_native_accel::{morton_encode_2d_batch, simd_aabb_intersect_soa};
use root_columns::RootColumns;
use std::sync::Arc;

/// Compact 32-bit interned node identifier (`NodeId::NONE == u32::MAX`).
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u32);

impl NodeId {
    pub const NONE: Self = Self(u32::MAX);

    #[inline]
    pub const fn is_some(self) -> bool {
        self.0 != u32::MAX
    }
}

impl Default for NodeId {
    #[inline]
    fn default() -> Self {
        Self::NONE
    }
}

/// 64-byte CPU cache-line-aligned block of 16 `f32` coordinate lanes.
#[repr(C, align(64))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CacheLineF32x16(pub [f32; 16]);

impl Default for CacheLineF32x16 {
    fn default() -> Self {
        Self([0.0; 16])
    }
}

const MAX_INTERNED_NODES: usize = 16_777_216;
const LBVH_LEAF_CAPACITY: usize = 16;

/// Bounded bidirectional `String <-> NodeId(u32)` interner.
#[derive(Clone, Debug, Default)]
pub struct NodeInterner {
    to_id: HashMap<Arc<str>, NodeId>,
    to_str: Vec<Arc<str>>,
}

impl NodeInterner {
    pub fn with_capacity(capacity: usize) -> Self {
        let capped = capacity.min(MAX_INTERNED_NODES);
        Self {
            to_id: HashMap::with_capacity(capped),
            to_str: Vec::with_capacity(capped),
        }
    }

    pub fn intern(&mut self, raw: &str) -> Result<NodeId, String> {
        if let Some(&existing) = self.to_id.get(raw) {
            return Ok(existing);
        }
        if self.to_str.len() >= MAX_INTERNED_NODES {
            return Err("DOCUMENT_RESOURCE_LIMIT: NodeId interner capacity exceeded".into());
        }
        let id = NodeId(self.to_str.len() as u32);
        let shared: Arc<str> = Arc::from(raw);
        self.to_str.push(Arc::clone(&shared));
        self.to_id.insert(shared, id);
        Ok(id)
    }

    #[inline]
    pub fn lookup_id(&self, raw: &str) -> Option<NodeId> {
        self.to_id.get(raw).copied()
    }

    #[inline]
    pub fn resolve(&self, id: NodeId) -> Option<&str> {
        self.to_str.get(id.0 as usize).map(Arc::as_ref)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.to_str.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.to_str.is_empty()
    }
}

/// Outward-directed `f64 -> f32` lower bound (`<= value` for all finite inputs).
#[inline]
pub fn f64_to_f32_floor_exact(value: f64) -> f32 {
    if !value.is_finite() {
        return f32::NAN;
    }
    let cast = value as f32;
    if !cast.is_finite() {
        return f32::NEG_INFINITY;
    }
    if f64::from(cast) > value {
        cast.next_down()
    } else {
        cast
    }
}

/// Outward-directed `f64 -> f32` upper bound (`>= value` for all finite inputs).
#[inline]
pub fn f64_to_f32_ceil_exact(value: f64) -> f32 {
    if !value.is_finite() {
        return f32::NAN;
    }
    let cast = value as f32;
    if !cast.is_finite() {
        return f32::INFINITY;
    }
    if f64::from(cast) < value {
        cast.next_up()
    } else {
        cast
    }
}

/// Compact flag bits packed into `SceneHotSoA::flags_kind`.
pub mod node_hot_flags {
    pub const VISIBLE: u32 = 1 << 0;
    pub const CLIP: u32 = 1 << 1;
    pub const MASK: u32 = 1 << 2;
    pub const HAS_EFFECTS: u32 = 1 << 3;
    pub const UNKNOWN_BOUNDS: u32 = 1 << 4;
}

/// Authoring record inserted into `SceneHotSoA`.
#[derive(Clone, Copy, Debug)]
pub struct HotNodeInput {
    pub id: NodeId,
    pub parent: NodeId,
    pub first_child: NodeId,
    pub next_sibling: NodeId,
    pub painter_rank: u32,
    pub flags_kind: u32,
    pub optical_halo: f32,
    /// Conservative world-space AABB `Some([min_x, min_y, max_x, max_y])`, or
    /// `None` when optical bounds are unknown (masks / 3D / unbounded backdrops).
    pub world_bounds: Option<[f64; 4]>,
    pub world_affine: [f64; 6],
}

/// Cache-line-friendly Structure-of-Arrays (SoA) hot spatial & hierarchy columns.
#[derive(Clone, Debug, Default)]
pub struct SceneHotSoA {
    pub min_x: Vec<f32>,
    pub min_y: Vec<f32>,
    pub max_x: Vec<f32>,
    pub max_y: Vec<f32>,
    pub optical_halo: Vec<f32>,
    pub flags_kind: Vec<u32>,
    pub node_ids: Vec<NodeId>,
    pub painter_ranks: Vec<u32>,
    pub parent: Vec<NodeId>,
    pub first_child: Vec<NodeId>,
    pub next_sibling: Vec<NodeId>,
    pub world_affine: Vec<[f64; 6]>,
}

impl SceneHotSoA {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            min_x: Vec::with_capacity(cap),
            min_y: Vec::with_capacity(cap),
            max_x: Vec::with_capacity(cap),
            max_y: Vec::with_capacity(cap),
            optical_halo: Vec::with_capacity(cap),
            flags_kind: Vec::with_capacity(cap),
            node_ids: Vec::with_capacity(cap),
            painter_ranks: Vec::with_capacity(cap),
            parent: Vec::with_capacity(cap),
            first_child: Vec::with_capacity(cap),
            next_sibling: Vec::with_capacity(cap),
            world_affine: Vec::with_capacity(cap),
        }
    }

    pub fn push(&mut self, item: HotNodeInput) -> u32 {
        let slot = self.node_ids.len();
        let (x0, y0, x1, y1, extra_flag) = match item.world_bounds {
            Some([bx0, by0, bx1, by1])
                if bx0.is_finite()
                    && by0.is_finite()
                    && bx1.is_finite()
                    && by1.is_finite()
                    && bx0 <= bx1
                    && by0 <= by1 =>
            {
                let fx0 = f64_to_f32_floor_exact(bx0);
                let fy0 = f64_to_f32_floor_exact(by0);
                let fx1 = f64_to_f32_ceil_exact(bx1);
                let fy1 = f64_to_f32_ceil_exact(by1);
                if fx0.is_finite() && fy0.is_finite() && fx1.is_finite() && fy1.is_finite() {
                    (fx0, fy0, fx1, fy1, 0)
                } else {
                    (
                        f32::NAN,
                        f32::NAN,
                        f32::NAN,
                        f32::NAN,
                        node_hot_flags::UNKNOWN_BOUNDS,
                    )
                }
            }
            _ => (
                f32::NAN,
                f32::NAN,
                f32::NAN,
                f32::NAN,
                node_hot_flags::UNKNOWN_BOUNDS,
            ),
        };
        self.min_x.push(x0);
        self.min_y.push(y0);
        self.max_x.push(x1);
        self.max_y.push(y1);
        self.optical_halo.push(item.optical_halo);
        self.flags_kind.push(item.flags_kind | extra_flag);
        self.node_ids.push(item.id);
        self.painter_ranks.push(item.painter_rank);
        self.parent.push(item.parent);
        self.first_child.push(item.first_child);
        self.next_sibling.push(item.next_sibling);
        self.world_affine.push(item.world_affine);
        slot as u32
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.node_ids.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.node_ids.is_empty()
    }
}

/// 32-byte flat LBVH node (`2` nodes fit in one 64-byte CPU cache line).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LbvhNode {
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
    /// Internal node: left child index; Leaf node: start offset in Morton-ordered leaf columns.
    pub left_or_start: u32,
    /// Internal node: right child index; Leaf node: element count (`1..=16`).
    pub right_or_count: u32,
    /// Bit 0: `1` = leaf, `0` = internal branch.
    pub flags: u32,
    /// Aggregated `flags_kind` OR-mask across all descendants in this subtree.
    pub subtree_mask: u32,
}

const _: [(); 32] = [(); std::mem::size_of::<LbvhNode>()];
const _: [(); 64] = [(); std::mem::align_of::<CacheLineF32x16>()];

/// Adaptive 8-bit LSD radix sort for `(u64, u32)` Morton code pairs with
/// single-pass histogram and constant-byte skip (`TAOCP` Vol. 3 §5.2.5).
/// Stability preserves ascending slot order on duplicate Morton codes,
/// matching `ordered.sort_unstable()` bit-for-bit.
fn radix_sort_morton_pairs(items: &mut [(u64, u32)]) {
    let n = items.len();
    if n < 256 {
        items.sort_unstable();
        return;
    }
    let first_k = items[0].0;
    let mut counts = [[0u32; 256]; 8];
    for &(k, _) in items.iter() {
        for pass in 0..8 {
            counts[pass][((k >> (pass * 8)) & 0xff) as usize] += 1;
        }
    }
    let n_u32 = n as u32;
    let mut scratch = vec![(0u64, 0u32); n];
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
            for &item in items.iter() {
                let b = ((item.0 >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                scratch[dst] = item;
            }
        } else {
            for &item in &scratch {
                let b = ((item.0 >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                items[dst] = item;
            }
        }
        src_is_items = !src_is_items;
    }
    if !src_is_items {
        items.copy_from_slice(&scratch);
    }
}

/// Adaptive 8-bit LSD radix sort for `(u32, NodeId)` painter-rank pairs.
fn radix_sort_ranked_ids(items: &mut [(u32, NodeId)]) {
    let n = items.len();
    if n < 256 {
        items.sort_unstable_by_key(|&(rank, _)| rank);
        return;
    }
    let first_k = items[0].0;
    let mut counts = [[0u32; 256]; 4];
    for &(k, _) in items.iter() {
        for pass in 0..4 {
            counts[pass][((k >> (pass * 8)) & 0xff) as usize] += 1;
        }
    }
    let n_u32 = n as u32;
    let mut scratch = vec![(0u32, NodeId::NONE); n];
    let mut src_is_items = true;
    for pass in 0..4 {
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
            for &item in items.iter() {
                let b = ((item.0 >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                scratch[dst] = item;
            }
        } else {
            for &item in &scratch {
                let b = ((item.0 >> shift) & 0xff) as usize;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                items[dst] = item;
            }
        }
        src_is_items = !src_is_items;
    }
    if !src_is_items {
        items.copy_from_slice(&scratch);
    }
}

/// Flat Morton Z-Order Linear BVH with SIMD leaf SoA columns.
#[derive(Clone, Debug, Default)]
pub struct FlatLbvh {
    nodes: Vec<LbvhNode>,
    leaf_min_x: Vec<f32>,
    leaf_min_y: Vec<f32>,
    leaf_max_x: Vec<f32>,
    leaf_max_y: Vec<f32>,
    leaf_slots: Vec<u32>,
    unbounded_slots: Vec<u32>,
}

impl FlatLbvh {
    pub fn build(soa: &SceneHotSoA) -> Self {
        let n = soa.len();
        if n == 0 {
            return Self::default();
        }
        let mut finite_slots = Vec::with_capacity(n);
        let mut unbounded_slots = Vec::new();
        let mut scene_min_x = f32::INFINITY;
        let mut scene_min_y = f32::INFINITY;
        let mut scene_max_x = f32::NEG_INFINITY;
        let mut scene_max_y = f32::NEG_INFINITY;

        for slot in 0..n {
            let flags = soa.flags_kind[slot];
            if (flags & node_hot_flags::VISIBLE) == 0 {
                continue;
            }
            if (flags & node_hot_flags::UNKNOWN_BOUNDS) != 0 {
                unbounded_slots.push(slot as u32);
                continue;
            }
            let (x0, y0, x1, y1) = (
                soa.min_x[slot],
                soa.min_y[slot],
                soa.max_x[slot],
                soa.max_y[slot],
            );
            let cx = 0.5 * (x0 + x1);
            let cy = 0.5 * (y0 + y1);
            if !cx.is_finite() || !cy.is_finite() {
                unbounded_slots.push(slot as u32);
                continue;
            }
            scene_min_x = scene_min_x.min(cx);
            scene_min_y = scene_min_y.min(cy);
            scene_max_x = scene_max_x.max(cx);
            scene_max_y = scene_max_y.max(cy);
            finite_slots.push((slot as u32, cx, cy));
        }

        if finite_slots.is_empty() {
            return Self {
                unbounded_slots,
                ..Self::default()
            };
        }

        let extent_x = f64::from(scene_max_x) - f64::from(scene_min_x);
        let extent_y = f64::from(scene_max_y) - f64::from(scene_min_y);
        let scale_x = if extent_x > 1e-12 {
            f64::from(u32::MAX) / extent_x
        } else {
            0.0
        };
        let scale_y = if extent_y > 1e-12 {
            f64::from(u32::MAX) / extent_y
        } else {
            0.0
        };

        let mut qx = Vec::with_capacity(finite_slots.len());
        let mut qy = Vec::with_capacity(finite_slots.len());
        for &(_, cx, cy) in &finite_slots {
            let ux = ((f64::from(cx) - f64::from(scene_min_x)) * scale_x)
                .clamp(0.0, f64::from(u32::MAX)) as u32;
            let uy = ((f64::from(cy) - f64::from(scene_min_y)) * scale_y)
                .clamp(0.0, f64::from(u32::MAX)) as u32;
            qx.push(ux);
            qy.push(uy);
        }
        let mut codes = vec![0_u64; finite_slots.len()];
        morton_encode_2d_batch(&qx, &qy, &mut codes);

        let mut ordered: Vec<(u64, u32)> = codes
            .into_iter()
            .zip(finite_slots.into_iter().map(|(slot, _, _)| slot))
            .collect();
        radix_sort_morton_pairs(&mut ordered);

        let count = ordered.len();
        let mut leaf_min_x = Vec::with_capacity(count);
        let mut leaf_min_y = Vec::with_capacity(count);
        let mut leaf_max_x = Vec::with_capacity(count);
        let mut leaf_max_y = Vec::with_capacity(count);
        let mut leaf_slots = Vec::with_capacity(count);
        let mut leaf_flags = Vec::with_capacity(count);
        for &(_, slot) in &ordered {
            let idx = slot as usize;
            leaf_min_x.push(soa.min_x[idx]);
            leaf_min_y.push(soa.min_y[idx]);
            leaf_max_x.push(soa.max_x[idx]);
            leaf_max_y.push(soa.max_y[idx]);
            leaf_slots.push(slot);
            leaf_flags.push(soa.flags_kind[idx]);
        }

        let mut nodes = Vec::with_capacity((count.div_ceil(LBVH_LEAF_CAPACITY)) * 2 + 1);
        Self::build_recursive(
            &ordered,
            &leaf_min_x,
            &leaf_min_y,
            &leaf_max_x,
            &leaf_max_y,
            &leaf_flags,
            0,
            count,
            &mut nodes,
        );

        Self {
            nodes,
            leaf_min_x,
            leaf_min_y,
            leaf_max_x,
            leaf_max_y,
            leaf_slots,
            unbounded_slots,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn build_recursive(
        ordered: &[(u64, u32)],
        min_x: &[f32],
        min_y: &[f32],
        max_x: &[f32],
        max_y: &[f32],
        flags: &[u32],
        start: usize,
        end: usize,
        nodes: &mut Vec<LbvhNode>,
    ) -> u32 {
        let my_index = nodes.len() as u32;
        nodes.push(LbvhNode {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 0.0,
            max_y: 0.0,
            left_or_start: 0,
            right_or_count: 0,
            flags: 0,
            subtree_mask: 0,
        });

        let len = end - start;
        if len <= LBVH_LEAF_CAPACITY {
            let mut bx0 = f32::INFINITY;
            let mut by0 = f32::INFINITY;
            let mut bx1 = f32::NEG_INFINITY;
            let mut by1 = f32::NEG_INFINITY;
            let mut mask = 0_u32;
            for i in start..end {
                bx0 = bx0.min(min_x[i]);
                by0 = by0.min(min_y[i]);
                bx1 = bx1.max(max_x[i]);
                by1 = by1.max(max_y[i]);
                mask |= flags[i];
            }
            nodes[my_index as usize] = LbvhNode {
                min_x: bx0,
                min_y: by0,
                max_x: bx1,
                max_y: by1,
                left_or_start: start as u32,
                right_or_count: len as u32,
                flags: 1,
                subtree_mask: mask,
            };
            return my_index;
        }

        // Karras highest-differing-Morton-bit split (falls back to balanced midpoint on ties).
        let first_code = ordered[start].0;
        let last_code = ordered[end - 1].0;
        let split = if first_code == last_code {
            start + len / 2
        } else {
            let common_prefix = (first_code ^ last_code).leading_zeros();
            let mut lo = start;
            let mut step = len;
            while step > 1 {
                let half = step.div_ceil(2);
                let mid = lo + half;
                if mid < end && (first_code ^ ordered[mid].0).leading_zeros() > common_prefix {
                    lo = mid;
                }
                step -= half;
            }
            (lo + 1).clamp(start + 1, end - 1)
        };

        let left = Self::build_recursive(
            ordered, min_x, min_y, max_x, max_y, flags, start, split, nodes,
        );
        let right = Self::build_recursive(
            ordered, min_x, min_y, max_x, max_y, flags, split, end, nodes,
        );
        let l = nodes[left as usize];
        let r = nodes[right as usize];
        nodes[my_index as usize] = LbvhNode {
            min_x: l.min_x.min(r.min_x),
            min_y: l.min_y.min(r.min_y),
            max_x: l.max_x.max(r.max_x),
            max_y: l.max_y.max(r.max_y),
            left_or_start: left,
            right_or_count: right,
            flags: 0,
            subtree_mask: l.subtree_mask | r.subtree_mask,
        };
        my_index
    }

    #[inline]
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// Query all SoA slots intersecting closed world box `[min_x, min_y, max_x, max_y]`.
    pub fn query_slots(&self, query_f64: [f64; 4], out_slots: &mut Vec<u32>) {
        let q = [
            f64_to_f32_floor_exact(query_f64[0]),
            f64_to_f32_floor_exact(query_f64[1]),
            f64_to_f32_ceil_exact(query_f64[2]),
            f64_to_f32_ceil_exact(query_f64[3]),
        ];
        out_slots.extend_from_slice(&self.unbounded_slots);
        if self.nodes.is_empty() {
            return;
        }
        let mut stack = [0_u32; 128];
        let mut sp = 1_usize;
        let mut leaf_hits = [0_u32; LBVH_LEAF_CAPACITY];

        while sp > 0 {
            sp -= 1;
            let node = &self.nodes[stack[sp] as usize];
            if node.max_x < q[0] || node.min_x > q[2] || node.max_y < q[1] || node.min_y > q[3] {
                continue;
            }
            if (node.flags & 1) != 0 {
                let start = node.left_or_start as usize;
                let end = start + node.right_or_count as usize;
                let hits = simd_aabb_intersect_soa(
                    &self.leaf_min_x[start..end],
                    &self.leaf_min_y[start..end],
                    &self.leaf_max_x[start..end],
                    &self.leaf_max_y[start..end],
                    q,
                    &mut leaf_hits[..end - start],
                );
                for &local_idx in &leaf_hits[..hits] {
                    out_slots.push(self.leaf_slots[start + local_idx as usize]);
                }
            } else {
                // Bounded stack fallback: if pathological tree depth >= 127, visit right directly.
                if sp + 2 <= stack.len() {
                    stack[sp] = node.right_or_count;
                    stack[sp + 1] = node.left_or_start;
                    sp += 2;
                } else {
                    self.collect_all_leaves(node.left_or_start, q, out_slots);
                    self.collect_all_leaves(node.right_or_count, q, out_slots);
                }
            }
        }
    }

    fn collect_all_leaves(&self, idx: u32, q: [f32; 4], out_slots: &mut Vec<u32>) {
        let node = &self.nodes[idx as usize];
        if node.max_x < q[0] || node.min_x > q[2] || node.max_y < q[1] || node.min_y > q[3] {
            return;
        }
        if (node.flags & 1) != 0 {
            let start = node.left_or_start as usize;
            let end = start + node.right_or_count as usize;
            let mut leaf_hits = [0_u32; LBVH_LEAF_CAPACITY];
            let hits = simd_aabb_intersect_soa(
                &self.leaf_min_x[start..end],
                &self.leaf_min_y[start..end],
                &self.leaf_max_x[start..end],
                &self.leaf_max_y[start..end],
                q,
                &mut leaf_hits[..end - start],
            );
            for &local_idx in &leaf_hits[..hits] {
                out_slots.push(self.leaf_slots[start + local_idx as usize]);
            }
        } else {
            self.collect_all_leaves(node.left_or_start, q, out_slots);
            self.collect_all_leaves(node.right_or_count, q, out_slots);
        }
    }
}

/// One artboard/cluster Bottom-Level Acceleration Structure (BLAS) with mutable
/// rigid Top-Level translation `[dx, dy]` so dragging a 500-child artboard updates
/// 2 `f64` numbers in `O(1)` without rebuilding its Bottom-Level `FlatLbvh`.
#[derive(Clone, Debug)]
pub struct ArtboardClusterBlas {
    pub root_id: NodeId,
    pub translation: [f64; 2],
    pub local_envelope: Option<[f64; 4]>,
    pub soa: SceneHotSoA,
    pub blas: FlatLbvh,
}

/// Complete Two-Level Page Spatial Index (`NodeInterner` + Top-Level Clusters +
/// Bottom-Level Morton `FlatLbvh`).
#[derive(Clone, Debug, Default)]
pub struct TwoLevelLbvh {
    pub interner: NodeInterner,
    clusters: Vec<ArtboardClusterBlas>,
    roots: RootColumns,
    cluster_by_root: HashMap<NodeId, usize>,
}

impl TwoLevelLbvh {
    pub fn new(interner: NodeInterner, clusters: Vec<ArtboardClusterBlas>) -> Self {
        let mut cluster_by_root = HashMap::with_capacity(clusters.len());
        for (idx, c) in clusters.iter().enumerate() {
            cluster_by_root.insert(c.root_id, idx);
        }
        Self {
            interner,
            roots: RootColumns::from_clusters(&clusters),
            clusters,
            cluster_by_root,
        }
    }

    /// Read-only cluster view for geometry queries and WASM bounds publication.
    pub fn clusters(&self) -> &[ArtboardClusterBlas] {
        &self.clusters
    }

    /// `O(1)` rigid artboard translation update in Top-Level Acceleration Structure
    /// without touching or rebuilding the cluster's Bottom-Level `FlatLbvh`.
    pub fn translate_cluster(&mut self, root_id: NodeId, dx: f64, dy: f64) -> Result<(), String> {
        if !dx.is_finite() || !dy.is_finite() {
            return Err("Non-finite TLAS cluster translation".into());
        }
        let &idx = self
            .cluster_by_root
            .get(&root_id)
            .ok_or_else(|| "Unknown TLAS cluster root NodeId".to_string())?;
        let [x, y] = self.clusters[idx].translation;
        let next = [x + dx, y + dy];
        if next.iter().any(|v| !v.is_finite()) {
            return Err("TLAS translation overflow".into());
        }
        self.clusters[idx].translation = next;
        self.roots.update(idx, &self.clusters[idx]);
        Ok(())
    }

    /// Query all surviving `(painter_rank, NodeId)` pairs intersecting `world_query`
    /// in strict ascending painter order.
    pub fn query_painter_ordered(&self, world_query: [f64; 4]) -> Vec<NodeId> {
        let [qx0, qy0, qx1, qy1] = world_query;
        let mut ranked: Vec<(u32, NodeId)> = Vec::new();
        let mut scratch_slots: Vec<u32> = Vec::new();

        self.roots.visit(world_query, |index| {
            let cluster = &self.clusters[index];
            let [tx, ty] = cluster.translation;
            if let Some([lx0, ly0, lx1, ly1]) = cluster.local_envelope {
                if (lx1 + tx) < qx0 || (lx0 + tx) > qx1 || (ly1 + ty) < qy0 || (ly0 + ty) > qy1 {
                    return;
                }
            }
            let local_query = [qx0 - tx, qy0 - ty, qx1 - tx, qy1 - ty];
            scratch_slots.clear();
            cluster.blas.query_slots(local_query, &mut scratch_slots);
            for &slot in &scratch_slots {
                let s = slot as usize;
                ranked.push((cluster.soa.painter_ranks[s], cluster.soa.node_ids[s]));
            }
        });
        radix_sort_ranked_ids(&mut ranked);
        ranked.into_iter().map(|(_, id)| id).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_interner_and_64b_soa_and_two_level_lbvh_match_bruteforce_oracle_and_translate_o1() {
        assert_eq!(std::mem::size_of::<LbvhNode>(), 32);
        assert_eq!(std::mem::align_of::<CacheLineF32x16>(), 64);

        let mut interner = NodeInterner::with_capacity(512);
        let mut clusters = Vec::new();
        let mut oracle_items: Vec<(u32, NodeId, usize, Option<[f64; 4]>)> = Vec::new();
        let mut painter_rank = 0_u32;

        for c_idx in 0..8_usize {
            let root_name = format!("artboard-{c_idx}");
            let root_id = interner.intern(&root_name).unwrap();
            assert_eq!(interner.lookup_id(&root_name), Some(root_id));
            assert_eq!(interner.resolve(root_id), Some(root_name.as_str()));

            let mut soa = SceneHotSoA::with_capacity(66);
            let base_x = (c_idx as f64) * 500.0;
            let base_y = ((c_idx % 3) as f64) * 400.0;
            let mut env = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            let mut has_unknown = false;

            for i in 0..65_usize {
                let name = format!("n-{c_idx}-{i}");
                let nid = interner.intern(&name).unwrap();
                let rank = painter_rank;
                painter_rank += 1;
                let bounds = if c_idx == 3 && i == 64 {
                    // One unknown-optical-support node (e.g. unbounded backdrop/3D) must NEVER be culled!
                    has_unknown = true;
                    None
                } else {
                    let x0 = base_x + ((i % 8) as f64) * 35.125;
                    let y0 = base_y + ((i / 8) as f64) * 28.375;
                    let b = [x0, y0, x0 + 22.75, y0 + 19.5];
                    env[0] = env[0].min(b[0]);
                    env[1] = env[1].min(b[1]);
                    env[2] = env[2].max(b[2]);
                    env[3] = env[3].max(b[3]);
                    Some(b)
                };
                soa.push(HotNodeInput {
                    id: nid,
                    parent: root_id,
                    first_child: NodeId::NONE,
                    next_sibling: NodeId::NONE,
                    painter_rank: rank,
                    flags_kind: node_hot_flags::VISIBLE,
                    optical_halo: 0.0,
                    world_bounds: bounds,
                    world_affine: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                });
                oracle_items.push((rank, nid, c_idx, bounds));
            }
            let blas = FlatLbvh::build(&soa);
            assert!(blas.node_count() >= 7);
            clusters.push(ArtboardClusterBlas {
                root_id,
                translation: [0.0, 0.0],
                local_envelope: (!has_unknown).then_some(env),
                soa,
                blas,
            });
        }

        let artboard_0 = clusters[0].root_id;
        let mut tlas = TwoLevelLbvh::new(interner, clusters);
        let mut offsets = [[0.0_f64; 2]; 8];

        let verify_query = |tlas: &TwoLevelLbvh, offsets: &[[f64; 2]; 8], q: [f64; 4]| {
            let got = tlas.query_painter_ordered(q);
            // Must be strictly painter-ordered with no missing oracle survivors!
            let expected: Vec<NodeId> = oracle_items
                .iter()
                .filter_map(|&(_rank, nid, c_idx, bounds)| {
                    let keep = match bounds {
                        None => true,
                        Some([x0, y0, x1, y1]) => {
                            let [dx, dy] = offsets[c_idx];
                            !((x1 + dx) < q[0]
                                || (x0 + dx) > q[2]
                                || (y1 + dy) < q[1]
                                || (y0 + dy) > q[3])
                        }
                    };
                    keep.then_some(nid)
                })
                .collect();
            for req in &expected {
                assert!(
                    got.contains(req),
                    "LBVH falsely culled visible NodeId({}): query={q:?}",
                    req.0
                );
            }
            // Verify strict ascending NodeId/painter order and sub-linear culling.
            assert!(got.windows(2).all(|w| w[0].0 < w[1].0));
            assert!(
                got.len() < 120,
                "expected broad-phase cull, got {}",
                got.len()
            );
        };

        verify_query(&tlas, &offsets, [15.0, 10.0, 190.0, 140.0]);

        // O(1) rigid artboard translation moves artboard-0 by (+2000, +1500) without BLAS rebuild!
        tlas.translate_cluster(artboard_0, 2000.0, 1500.0).unwrap();
        offsets[0] = [2000.0, 1500.0];
        verify_query(&tlas, &offsets, [2010.0, 1505.0, 2180.0, 1620.0]);
        verify_query(&tlas, &offsets, [15.0, 10.0, 190.0, 140.0]);
    }

    #[test]
    fn radix_sorts_handle_invariant_min_max_bytes_and_match_std_sort_exactly() {
        // Edge case where min_k and max_k share identical low bytes (0x0001 and
        // 0x0100_0001) while interior keys differ in bytes 0..2.
        let mut morton: Vec<(u64, u32)> = (0..512u32)
            .map(|i| {
                let k = match i {
                    0 => 0x0000_0001u64,
                    1 => 0x0100_0001u64,
                    _ => ((i as u64).wrapping_mul(2654435761) & 0x00ff_ffff) | 0x0000_0002,
                };
                (k, i)
            })
            .collect();
        let mut expected_morton = morton.clone();
        expected_morton.sort();
        radix_sort_morton_pairs(&mut morton);
        assert_eq!(morton, expected_morton);

        let mut ranked: Vec<(u32, NodeId)> = (0..1024u32)
            .map(|i| {
                let rank = match i {
                    0 => 0x0000_0001u32,
                    1 => 0x0100_0001u32,
                    _ => (i.wrapping_mul(1103515245) & 0x00ff_ffff) + 2,
                };
                (rank, NodeId(i))
            })
            .collect();
        let mut expected_ranked = ranked.clone();
        expected_ranked.sort_by_key(|&(rank, _)| rank);
        radix_sort_ranked_ids(&mut ranked);
        assert_eq!(ranked, expected_ranked);
    }
}
