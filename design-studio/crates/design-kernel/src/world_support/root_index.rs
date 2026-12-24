//! Broad-phase query over one immutable list of painter-ordered roots.
use super::{
    Bounds, Entry, WorldSupport,
    columns::{LANES, ProjectionBlock},
    outside,
};
use crate::math::{Rect, Transform};
use smallvec::SmallVec;
use std::{mem::size_of, ops::Range};

const LEAF_ROOTS: usize = 8;

/// Each leaf entry pairs the painter-order `rank` with its immutable `WorldEntries`
/// row (`u32::MAX` when unindexed), eliminating HashMap lookups on every BVH leaf.
pub(crate) struct RootIndex {
    entries: Vec<(u32, u32)>,
    fallback: Vec<(u32, u32)>,
    nodes: BranchColumns,
}

// Links stay compact and every geometric field is stored in the same
// numeric column order as leaf proofs. u32::MAX identifies a leaf branch.
#[repr(C)]
struct Branch {
    start: u32,
    end: u32,
    children: [u32; 2],
}

const _: () = {
    assert!(size_of::<Branch>() == 16);
    assert!(std::mem::align_of::<Branch>() == 4);
    assert!(std::mem::offset_of!(Branch, start) == 0);
    assert!(std::mem::offset_of!(Branch, end) == 4);
    assert!(std::mem::offset_of!(Branch, children) == 8);
};

struct BranchColumns {
    links: Vec<Branch>,
    support: Vec<ProjectionBlock>,
}

impl BranchColumns {
    fn with_capacity(count: usize) -> Self {
        Self {
            links: Vec::with_capacity(count),
            support: Vec::with_capacity(count.div_ceil(LANES)),
        }
    }

    fn upper_bytes(count: usize) -> usize {
        count.saturating_mul(size_of::<Branch>()).saturating_add(
            count
                .div_ceil(LANES)
                .saturating_mul(size_of::<ProjectionBlock>()),
        )
    }

    fn push(&mut self, span: Range<usize>, entry: &Entry) -> usize {
        let index = self.links.len();
        if index % LANES == 0 {
            self.support.push(ProjectionBlock::default());
        }
        self.links.push(Branch {
            start: span.start as u32,
            end: span.end as u32,
            children: [u32::MAX; 2],
        });
        self.write(index, entry);
        index
    }

    fn write(&mut self, index: usize, entry: &Entry) {
        self.support[index / LANES].write(index % LANES, entry);
    }

    #[inline]
    fn project(&self, index: usize, camera: Transform) -> Bounds {
        self.support[index / LANES].project(index % LANES, camera)
    }

    fn set_children(&mut self, index: usize, left: usize, right: usize) {
        self.links[index].children = [left as u32, right as u32];
    }
}

impl RootIndex {
    pub(crate) fn root_count(&self) -> usize {
        self.entries.len().saturating_add(self.fallback.len())
    }

    pub(crate) fn bytes(&self) -> usize {
        self.entries
            .capacity()
            .saturating_add(self.fallback.capacity())
            .saturating_mul(size_of::<(u32, u32)>())
            .saturating_add(
                self.nodes
                    .links
                    .capacity()
                    .saturating_mul(size_of::<Branch>()),
            )
            .saturating_add(
                self.nodes
                    .support
                    .capacity()
                    .saturating_mul(size_of::<ProjectionBlock>()),
            )
    }

    pub(crate) fn build(
        support: &WorldSupport,
        roots: &[String],
        budget: usize,
        checkpoint: impl Fn() -> Result<(), String>,
    ) -> Result<Option<Self>, String> {
        if roots.len() <= LEAF_ROOTS
            || roots.len() > u32::MAX as usize
            || !support.has_certificates()
        {
            return Ok(None);
        }
        // Median leaves contain at least half a leaf of roots. Charge both
        // the index owner and the scratch used to build it.
        let branches = roots.len().div_ceil(LEAF_ROOTS).saturating_mul(4);
        let bytes = roots
            .len()
            .saturating_mul(size_of::<(u32, u32, Entry)>() + 2 * size_of::<(u32, u32)>())
            .saturating_add(BranchColumns::upper_bytes(branches));
        if bytes > super::LIMIT.min(budget).saturating_sub(support.bytes()) {
            return Ok(None);
        }
        let mut indexed = Vec::with_capacity(roots.len());
        let mut fallback = Vec::new();
        for (rank, id) in roots.iter().enumerate() {
            if rank % 64 == 0 {
                checkpoint()?;
            }
            let rank = rank as u32;
            match support.entries.row_and_entry(id) {
                Some((row, entry)) if matches!(entry.bounds, Bounds::Box(_)) => {
                    indexed.push((rank, row, entry))
                }
                Some((row, _)) => fallback.push((rank, row)),
                None => fallback.push((rank, u32::MAX)),
            }
        }
        if indexed.len() <= LEAF_ROOTS {
            return Ok(None);
        }
        let mut nodes = BranchColumns::with_capacity(branches);
        Self::split(&mut indexed, 0, &mut nodes, &checkpoint)?;
        let entries = indexed
            .into_iter()
            .map(|(rank, row, _)| (rank, row))
            .collect();
        Ok(Some(Self {
            entries,
            fallback,
            nodes,
        }))
    }

    fn split(
        roots: &mut [(u32, u32, Entry)],
        offset: usize,
        nodes: &mut BranchColumns,
        checkpoint: &impl Fn() -> Result<(), String>,
    ) -> Result<usize, String> {
        checkpoint()?;
        let mut combined = roots[0].2;
        for (position, (_, _, entry)) in roots[1..].iter().enumerate() {
            if position % 64 == 0 {
                checkpoint()?;
            }
            combined.bounds = combined.bounds.union(entry.bounds);
            combined.magnitude[0] = combined.magnitude[0].max(entry.magnitude[0]);
            combined.magnitude[1] = combined.magnitude[1].max(entry.magnitude[1]);
            combined.linear = combined.linear.max(entry.linear);
            combined.translation = combined.translation.max(entry.translation);
            combined.depth = combined.depth.min(entry.depth);
            combined.max_depth = combined.max_depth.max(entry.max_depth);
            combined.path_halo = combined.path_halo.max(entry.path_halo);
            combined.fixed_path = combined.fixed_path.max(entry.fixed_path);
        }
        let index = nodes.push(offset..offset + roots.len(), &combined);
        if roots.len() > LEAF_ROOTS {
            let Bounds::Box(bounds) = combined.bounds else {
                unreachable!("indexed roots have boxes");
            };
            let axis = usize::from(bounds[3] - bounds[1] > bounds[2] - bounds[0]);
            let center = |entry: &Entry| {
                let Bounds::Box(b) = entry.bounds else {
                    unreachable!("indexed roots have boxes");
                };
                b[axis] + b[axis + 2]
            };
            let middle = roots.len() / 2;
            roots.select_nth_unstable_by(middle, |a, b| {
                center(&a.2)
                    .total_cmp(&center(&b.2))
                    .then_with(|| a.0.cmp(&b.0))
            });
            let (left, right) = roots.split_at_mut(middle);
            let left = Self::split(left, offset, nodes, checkpoint)?;
            let right = Self::split(right, offset + middle, nodes, checkpoint)?;
            nodes.set_children(index, left, right);
        }
        Ok(index)
    }

    pub(crate) fn visible(
        &self,
        support: &WorldSupport,
        camera: Transform,
        guard: Rect,
        checkpoint: impl Fn() -> Result<(), String>,
    ) -> Result<Vec<usize>, String> {
        self.visible_with_leaf_visit(support, camera, guard, checkpoint, |_| {})
    }

    #[cfg(test)]
    pub(crate) fn visible_with_observer(
        &self,
        support: &WorldSupport,
        camera: Transform,
        guard: Rect,
        checkpoint: impl Fn() -> Result<(), String>,
        on_leaf: impl FnMut(usize),
    ) -> Result<Vec<usize>, String> {
        self.visible_with_leaf_visit(support, camera, guard, checkpoint, on_leaf)
    }

    fn visible_with_leaf_visit(
        &self,
        support: &WorldSupport,
        camera: Transform,
        guard: Rect,
        checkpoint: impl Fn() -> Result<(), String>,
        mut on_leaf: impl FnMut(usize),
    ) -> Result<Vec<usize>, String> {
        let mut visible = Vec::new();
        let mut pending: SmallVec<[u32; 64]> = SmallVec::new();
        pending.push(0);
        while let Some(index) = pending.pop() {
            checkpoint()?;
            let idx = index as usize;
            let node = &self.nodes.links[idx];
            // Merged bounds and positive error terms are conservative.
            // An uncertain projection, including overflow, visits the leaves.
            if outside(self.nodes.project(idx, camera), guard) {
                continue;
            }
            if node.children[0] != u32::MAX {
                pending.extend(node.children);
            } else {
                let span = node.start as usize..node.end as usize;
                for &(rank, row) in &self.entries[span] {
                    on_leaf(rank as usize);
                    if !support.culls_row(row, camera, guard) {
                        visible.push(rank as usize);
                    }
                }
            }
        }
        for (i, &(rank, row)) in self.fallback.iter().enumerate() {
            if i % 64 == 0 {
                checkpoint()?;
            }
            on_leaf(rank as usize);
            if row == u32::MAX || !support.culls_row(row, camera, guard) {
                visible.push(rank as usize);
            }
        }
        sort_root_ranks(&mut visible);
        Ok(visible)
    }
}

/// Adaptive 8-bit LSD radix sort for dense root painter ranks (`TAOCP` Vol. 3 §5.2.5),
/// skipping invariant bytes via exact `diff |= k ^ first_k` so typical pages
/// (`< 65,536` roots) sort in 1–2 linear passes without comparison branches.
fn sort_root_ranks(items: &mut [usize]) {
    let n = items.len();
    if n < 256 {
        items.sort_unstable();
        return;
    }
    let first_k = items[0];
    let mut diff = 0usize;
    for &k in items.iter() {
        diff |= k ^ first_k;
    }
    if diff == 0 {
        return;
    }
    let bytes = std::mem::size_of::<usize>();
    let mut scratch = vec![0usize; n];
    let mut src_is_items = true;
    for pass in 0..bytes {
        let shift = pass * 8;
        if ((diff >> shift) & 0xff) == 0 {
            continue;
        }
        let mut hist = [0u32; 256];
        if src_is_items {
            for &k in items.iter() {
                hist[(k >> shift) & 0xff] += 1;
            }
            let mut total = 0u32;
            for c in &mut hist {
                let v = *c;
                *c = total;
                total += v;
            }
            for &k in items.iter() {
                let b = (k >> shift) & 0xff;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                scratch[dst] = k;
            }
        } else {
            for &k in &scratch {
                hist[(k >> shift) & 0xff] += 1;
            }
            let mut total = 0u32;
            for c in &mut hist {
                let v = *c;
                *c = total;
                total += v;
            }
            for &k in &scratch {
                let b = (k >> shift) & 0xff;
                let dst = hist[b] as usize;
                hist[b] = (dst + 1) as u32;
                items[dst] = k;
            }
        }
        src_is_items = !src_is_items;
    }
    if !src_is_items {
        items.copy_from_slice(&scratch);
    }
}
