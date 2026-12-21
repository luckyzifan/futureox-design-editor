//! Revision-owned scene support. A lane keeps the original binary64 bound and
//! roundoff proof. Names are a cold lookup table into the numeric columns.
use super::{Bounds, Entry, ProjectionProof};
use crate::math::Transform;
use foldhash::quality::RandomState as FoldRandomState;
use std::{collections::HashMap, mem::size_of};

pub(super) const LANES: usize = 8;

#[derive(Clone, Copy, Default)]
#[repr(u8)]
enum BoundKind {
    #[default]
    Unknown,
    Empty,
    Box,
}

#[derive(Default)]
#[repr(C, align(64))]
pub(super) struct ProjectionBlock {
    axes: [[f64; LANES]; 4],
    magnitude: [[f64; LANES]; 2],
    linear: [f64; LANES],
    translation: [f64; LANES],
    path_halo: [f64; LANES],
    depth: [u32; LANES],
    max_depth: [u32; LANES],
    fixed_path: [u32; LANES],
    kind: [BoundKind; LANES],
}

impl ProjectionBlock {
    pub(super) fn write(&mut self, lane: usize, entry: &Entry) {
        self.kind[lane] = match entry.bounds {
            Bounds::Unknown => BoundKind::Unknown,
            Bounds::Empty => BoundKind::Empty,
            Bounds::Box(box_) => {
                for (axis, value) in self.axes.iter_mut().zip(box_) {
                    axis[lane] = value;
                }
                BoundKind::Box
            }
        };
        for (axis, value) in self.magnitude.iter_mut().zip(entry.magnitude) {
            axis[lane] = value;
        }
        self.linear[lane] = entry.linear;
        self.translation[lane] = entry.translation;
        self.path_halo[lane] = entry.path_halo;
        self.depth[lane] = entry.depth;
        self.max_depth[lane] = entry.max_depth;
        self.fixed_path[lane] = entry.fixed_path;
    }

    #[inline]
    fn bounds(&self, lane: usize) -> Bounds {
        match self.kind[lane] {
            BoundKind::Unknown => Bounds::Unknown,
            BoundKind::Empty => Bounds::Empty,
            BoundKind::Box => Bounds::Box(std::array::from_fn(|axis| self.axes[axis][lane])),
        }
    }

    #[inline]
    fn proof(&self, lane: usize) -> ProjectionProof {
        ProjectionProof {
            magnitude: [self.magnitude[0][lane], self.magnitude[1][lane]],
            linear: self.linear[lane],
            translation: self.translation[lane],
            depth: self.depth[lane],
            max_depth: self.max_depth[lane],
            path_halo: self.path_halo[lane],
            fixed_path: self.fixed_path[lane],
        }
    }

    #[inline]
    pub(super) fn project(&self, lane: usize, camera: Transform) -> Bounds {
        self.proof(lane).project(self.bounds(lane), camera)
    }

    pub(super) fn entry(&self, lane: usize) -> Entry {
        let p = self.proof(lane);
        Entry {
            bounds: self.bounds(lane),
            magnitude: p.magnitude,
            linear: p.linear,
            translation: p.translation,
            depth: p.depth,
            max_depth: p.max_depth,
            own_halo: 0.,
            path_halo: p.path_halo,
            own_fixed: 0,
            fixed_path: p.fixed_path,
        }
    }
}

#[derive(Default)]
#[repr(C)]
struct OwnSupportBlock {
    own_halo: [f64; LANES],
    own_fixed: [u32; LANES],
}

// Keep hot projection blocks 64-byte cache-line aligned and separate from cold
// own-halo metadata so `project()` never pulls `OwnSupportBlock` into L1.
const _: () = {
    assert!(size_of::<ProjectionBlock>() == 704);
    assert!(std::mem::align_of::<ProjectionBlock>() == 64);
    assert!(std::mem::offset_of!(ProjectionBlock, axes) == 0);
    assert!(std::mem::offset_of!(ProjectionBlock, magnitude) == 256);
    assert!(std::mem::offset_of!(ProjectionBlock, linear) == 384);
    assert!(std::mem::offset_of!(ProjectionBlock, translation) == 448);
    assert!(std::mem::offset_of!(ProjectionBlock, path_halo) == 512);
    assert!(std::mem::offset_of!(ProjectionBlock, depth) == 576);
    assert!(std::mem::offset_of!(ProjectionBlock, max_depth) == 608);
    assert!(std::mem::offset_of!(ProjectionBlock, fixed_path) == 640);
    assert!(std::mem::offset_of!(ProjectionBlock, kind) == 672);

    assert!(size_of::<OwnSupportBlock>() == 96);
    assert!(std::mem::align_of::<OwnSupportBlock>() == 8);
    assert!(std::mem::offset_of!(OwnSupportBlock, own_halo) == 0);
    assert!(std::mem::offset_of!(OwnSupportBlock, own_fixed) == 64);
};

/// Removal retires the name for this revision. Coordinates in the vacant
/// lane are unreachable, and its allocation is still charged to this owner.
#[derive(Default)]
pub(super) struct WorldEntries {
    by_id: HashMap<String, u32, FoldRandomState>,
    // Tombstones lower HashMap::capacity() without releasing its buckets.
    // Keep the charge at the high-water mark for this allocation.
    lookup_capacity: usize,
    projections: Vec<ProjectionBlock>,
    own: Vec<OwnSupportBlock>,
    lanes: usize,
    key_bytes: usize,
}

impl WorldEntries {
    const NAME_BUCKET_BYTES: usize = size_of::<(String, u32)>() + 32;
    const BLOCK_PAIR_BYTES: usize = size_of::<ProjectionBlock>() + size_of::<OwnSupportBlock>();

    #[allow(dead_code)]
    pub(super) fn with_capacity(entries: usize) -> Self {
        let by_id = HashMap::with_capacity_and_hasher(entries, FoldRandomState::default());
        let blocks = entries.div_ceil(LANES);
        Self {
            lookup_capacity: by_id.capacity(),
            by_id,
            projections: Vec::with_capacity(blocks),
            own: Vec::with_capacity(blocks),
            ..Self::default()
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.by_id.is_empty()
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.by_id.len()
    }

    /// Include key bytes and generous room for table/vector growth before
    /// admitting scratch allocations or adding another row.
    pub(super) fn upper_bytes(entries: usize, key_bytes: usize) -> usize {
        let doubled = entries.saturating_mul(2);
        let buckets = if entries == 0 { 0 } else { doubled.max(3) };
        Self::bytes_for(buckets, key_bytes)
    }

    fn bytes_for(entries: usize, key_bytes: usize) -> usize {
        entries
            .saturating_mul(Self::NAME_BUCKET_BYTES)
            .saturating_add(
                entries
                    .div_ceil(LANES)
                    .saturating_mul(Self::BLOCK_PAIR_BYTES),
            )
            .saturating_add(key_bytes)
    }

    pub(super) fn upper_after_insert(&self, key: &str) -> usize {
        Self::upper_bytes(
            self.lanes.saturating_add(1),
            self.key_bytes.saturating_add(key.len()),
        )
    }

    pub(super) fn bytes(&self) -> usize {
        self.lookup_capacity
            .saturating_mul(Self::NAME_BUCKET_BYTES)
            .saturating_add(
                self.projections
                    .capacity()
                    .saturating_mul(size_of::<ProjectionBlock>()),
            )
            .saturating_add(
                self.own
                    .capacity()
                    .saturating_mul(size_of::<OwnSupportBlock>()),
            )
            .saturating_add(self.key_bytes)
    }

    pub(super) fn insert(&mut self, key: String, entry: Entry) {
        if self.replace(&key, entry) {
            return;
        }
        let row = self.lanes;
        let block = row / LANES;
        if block == self.projections.len() {
            // Avoid Vec's initial four-block allocation for a small scene.
            if self.projections.capacity() == 0 {
                self.projections.reserve_exact(1);
            }
            if self.own.capacity() == 0 {
                self.own.reserve_exact(1);
            }
            self.projections.push(ProjectionBlock::default());
            self.own.push(OwnSupportBlock::default());
        }
        self.lanes += 1;
        self.key_bytes = self.key_bytes.saturating_add(key.capacity());
        self.by_id
            .insert(key, u32::try_from(row).expect("bounded world support row"));
        self.lookup_capacity = self.lookup_capacity.max(self.by_id.capacity());
        self.write(row, &entry);
    }

    fn write(&mut self, row: usize, entry: &Entry) {
        let block = row / LANES;
        let lane = row % LANES;
        self.projections[block].write(lane, entry);
        let own = &mut self.own[block];
        own.own_halo[lane] = entry.own_halo;
        own.own_fixed[lane] = entry.own_fixed;
    }

    pub(super) fn replace(&mut self, key: &str, entry: Entry) -> bool {
        let Some(&row) = self.by_id.get(key) else {
            return false;
        };
        self.write(row as usize, &entry);
        true
    }

    #[inline]
    fn row(&self, key: &str) -> Option<(usize, usize)> {
        let row = *self.by_id.get(key)? as usize;
        Some((row / LANES, row % LANES))
    }

    pub(super) fn get(&self, key: &str) -> Option<Entry> {
        self.row_and_entry(key).map(|(_, entry)| entry)
    }

    pub(super) fn row_and_entry(&self, key: &str) -> Option<(u32, Entry)> {
        let row = *self.by_id.get(key)?;
        let block = row as usize / LANES;
        let lane = row as usize % LANES;
        let mut entry = self.projections[block].entry(lane);
        let own = &self.own[block];
        entry.own_halo = own.own_halo[lane];
        entry.own_fixed = own.own_fixed[lane];
        Some((row, entry))
    }

    #[inline]
    pub(super) fn project_row(&self, row: u32, camera: Transform) -> Bounds {
        let idx = row as usize;
        self.projections
            .get(idx / LANES)
            .map_or(Bounds::Unknown, |block| block.project(idx % LANES, camera))
    }

    #[inline]
    pub(super) fn project(&self, key: &str, camera: Transform) -> Bounds {
        self.row(key).map_or(Bounds::Unknown, |(block, lane)| {
            self.projections[block].project(lane, camera)
        })
    }

    pub(super) fn retire(&mut self, key: &str) {
        self.by_id.remove(key);
    }

    #[cfg(test)]
    pub(super) fn contains_key(&self, key: &str) -> bool {
        self.by_id.contains_key(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(bounds: Bounds, halo: f64) -> Entry {
        Entry {
            bounds,
            magnitude: [1024., 2048.],
            linear: 6.,
            translation: 2000.,
            depth: 3,
            max_depth: 9,
            own_halo: halo,
            path_halo: halo * 2.,
            own_fixed: 6,
            fixed_path: 12,
        }
    }

    #[test]
    fn derived_lanes_keep_binary64_fields_and_distinct_admission_states() {
        let mut store = WorldEntries::default();
        for i in 0..LANES * 3 + 1 {
            let bounds = match i % 3 {
                0 => Bounds::Unknown,
                1 => Bounds::Empty,
                _ => Bounds::Box([-0., i as f64, 10.25, 1024.125]),
            };
            let expected = entry(bounds, i as f64 + 0.25);
            let key = i.to_string();
            store.insert(key.clone(), expected);
            let copied = store.get(&key).unwrap();
            assert_eq!(copied.own_halo.to_bits(), expected.own_halo.to_bits());
            assert_eq!(copied.path_halo.to_bits(), expected.path_halo.to_bits());
            assert_eq!(
                (
                    copied.depth,
                    copied.max_depth,
                    copied.own_fixed,
                    copied.fixed_path
                ),
                (3, 9, 6, 12)
            );
            match (bounds, copied.bounds) {
                (Bounds::Unknown, Bounds::Unknown) | (Bounds::Empty, Bounds::Empty) => {}
                (Bounds::Box(a), Bounds::Box(b)) => {
                    assert_eq!(a.map(f64::to_bits), b.map(f64::to_bits))
                }
                _ => panic!("support lane changed its bound kind"),
            }
        }
        assert_eq!(std::mem::size_of::<ProjectionBlock>(), 704);
        assert_eq!(std::mem::align_of::<ProjectionBlock>(), 64);
        assert_eq!(std::mem::size_of::<OwnSupportBlock>(), 96);
        assert_eq!(std::mem::align_of::<OwnSupportBlock>(), 8);
        let live_bytes = store.bytes();
        store.retire("2");
        assert!(store.get("2").is_none());
        assert!(matches!(
            store.project("2", Transform::default()),
            Bounds::Unknown
        ));
        assert!(store.bytes() >= live_bytes);
        assert!(matches!(store.get("1").unwrap().bounds, Bounds::Empty));
    }
}
