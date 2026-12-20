//! Broad-phase query over one immutable list of painter-ordered roots.
use super::{
    Bounds, Entry, WorldSupport,
    columns::{LANES, ProjectionBlock},
    outside,
};
use crate::math::{Rect, Transform};
use std::{mem::size_of, ops::Range};

const LEAF_ROOTS: usize = 8;

pub(crate) struct RootIndex {
    ranks: Vec<u32>,
    fallback: Vec<u32>,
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
        self.ranks.len().saturating_add(self.fallback.len())
    }

    pub(crate) fn bytes(&self) -> usize {
        self.ranks
            .capacity()
            .saturating_add(self.fallback.capacity())
            .saturating_mul(size_of::<u32>())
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
            .saturating_mul(size_of::<(u32, Entry)>() + 2 * size_of::<u32>())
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
            match support.entries.get(id) {
                Some(entry) if matches!(entry.bounds, Bounds::Box(_)) => {
                    indexed.push((rank, entry))
                }
                _ => fallback.push(rank),
            }
        }
        if indexed.len() <= LEAF_ROOTS {
            return Ok(None);
        }
        let mut nodes = BranchColumns::with_capacity(branches);
        Self::split(&mut indexed, 0, &mut nodes, &checkpoint)?;
        let ranks = indexed.into_iter().map(|(rank, _)| rank).collect();
        Ok(Some(Self {
            ranks,
            fallback,
            nodes,
        }))
    }

    fn split(
        roots: &mut [(u32, Entry)],
        offset: usize,
        nodes: &mut BranchColumns,
        checkpoint: &impl Fn() -> Result<(), String>,
    ) -> Result<usize, String> {
        checkpoint()?;
        let mut combined = roots[0].1;
        for (position, (_, entry)) in roots[1..].iter().enumerate() {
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
                center(&a.1)
                    .total_cmp(&center(&b.1))
                    .then_with(|| a.0.cmp(&b.0))
            });
            let (left, right) = roots.split_at_mut(middle);
            let left = Self::split(left, offset, nodes, checkpoint)?;
            let right = Self::split(right, offset + middle, nodes, checkpoint)?;
            nodes.set_children(index, left, right);
        }
        Ok(index)
    }

    pub(crate) fn visible<'a>(
        &self,
        support: &WorldSupport,
        id: impl Fn(usize) -> &'a str,
        camera: Transform,
        guard: Rect,
        checkpoint: impl Fn() -> Result<(), String>,
    ) -> Result<Vec<usize>, String> {
        let mut visible = Vec::new();
        let mut pending = vec![0];
        while let Some(index) = pending.pop() {
            checkpoint()?;
            let node = &self.nodes.links[index];
            // Merged bounds and positive error terms are conservative.
            // An uncertain projection, including overflow, visits the leaves.
            if outside(self.nodes.project(index, camera), guard) {
                continue;
            }
            if node.children[0] != u32::MAX {
                pending.extend(node.children.map(|child| child as usize));
            } else {
                let span = node.start as usize..node.end as usize;
                visible.extend(
                    self.ranks[span]
                        .iter()
                        .map(|&rank| rank as usize)
                        .filter(|&rank| !support.culls(id(rank), camera, guard)),
                );
            }
        }
        for (i, &rank) in self.fallback.iter().enumerate() {
            if i % 64 == 0 {
                checkpoint()?;
            }
            let rank = rank as usize;
            if !support.culls(id(rank), camera, guard) {
                visible.push(rank);
            }
        }
        visible.sort_unstable();
        Ok(visible)
    }
}
