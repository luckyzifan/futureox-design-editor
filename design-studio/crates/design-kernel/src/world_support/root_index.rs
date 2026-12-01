//! Broad-phase query over one immutable list of painter-ordered roots.
use super::{Bounds, Entry, WorldSupport, outside, projected_entry};
use crate::math::{Rect, Transform};
use std::{mem::size_of, ops::Range};

const LEAF_ROOTS: usize = 8;

pub(crate) struct RootIndex {
    ranks: Vec<usize>,
    fallback: Vec<usize>,
    nodes: Vec<Branch>,
}

struct Branch {
    entry: Entry,
    span: Range<usize>,
    children: Option<[usize; 2]>,
}

impl RootIndex {
    pub(crate) fn build(
        support: &WorldSupport,
        roots: &[String],
        budget: usize,
        checkpoint: impl Fn() -> Result<(), String>,
    ) -> Result<Option<Self>, String> {
        if roots.len() <= LEAF_ROOTS || !support.has_certificates() {
            return Ok(None);
        }
        // Median leaves contain at least half a leaf of roots. Charge both
        // the index owner and the scratch used to build it.
        let branches = roots.len().div_ceil(LEAF_ROOTS).saturating_mul(4);
        let bytes = roots
            .len()
            .saturating_mul(size_of::<(usize, Entry)>() + 2 * size_of::<usize>())
            .saturating_add(branches.saturating_mul(size_of::<Branch>()));
        if bytes > super::LIMIT.min(budget).saturating_sub(support.bytes()) {
            return Ok(None);
        }
        let mut indexed = Vec::with_capacity(roots.len());
        let mut fallback = Vec::new();
        for (rank, id) in roots.iter().enumerate() {
            if rank % 64 == 0 {
                checkpoint()?;
            }
            match support.entries.get(id) {
                Some(entry) if matches!(entry.bounds, Bounds::Box(_)) => {
                    indexed.push((rank, *entry))
                }
                _ => fallback.push(rank),
            }
        }
        if indexed.len() <= LEAF_ROOTS {
            return Ok(None);
        }
        let mut nodes = Vec::with_capacity(branches);
        Self::split(&mut indexed, 0, &mut nodes, &checkpoint)?;
        let ranks = indexed.into_iter().map(|(rank, _)| rank).collect();
        Ok(Some(Self {
            ranks,
            fallback,
            nodes,
        }))
    }

    fn split(
        roots: &mut [(usize, Entry)],
        offset: usize,
        nodes: &mut Vec<Branch>,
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
        let index = nodes.len();
        nodes.push(Branch {
            entry: combined,
            span: offset..offset + roots.len(),
            children: None,
        });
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
            nodes[index].children = Some([left, right]);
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
            let node = &self.nodes[index];
            // Merged bounds and positive error terms are conservative.
            // An uncertain projection, including overflow, visits the leaves.
            if outside(projected_entry(&node.entry, camera), guard) {
                continue;
            }
            if let Some(children) = node.children {
                pending.extend(children);
            } else {
                visible.extend(
                    self.ranks[node.span.clone()]
                        .iter()
                        .copied()
                        .filter(|&rank| !support.culls(id(rank), camera, guard)),
                );
            }
        }
        for (i, &rank) in self.fallback.iter().enumerate() {
            if i % 64 == 0 {
                checkpoint()?;
            }
            if !support.culls(id(rank), camera, guard) {
                visible.push(rank);
            }
        }
        visible.sort_unstable();
        Ok(visible)
    }
}
