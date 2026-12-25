//! Importers build ordinary ordered maps. An installed editable scene can freeze
//! its keys once; snapshots then share that index and a persistent vector of
//! immutable node payloads. A property change replaces a slot, never the index.
use super::Node;
use foldhash::quality::RandomState as FoldRandomState;
use hashbrown::HashTable;
use im::Vector;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::{
    collections::{BTreeMap, btree_map},
    fmt,
    hash::BuildHasher,
    ops::Index,
    slice,
    sync::Arc,
};

pub enum EitherIter<L, R> {
    Left(L),
    Right(R),
}

impl<L, R, T> Iterator for EitherIter<L, R>
where
    L: Iterator<Item = T>,
    R: Iterator<Item = T>,
{
    type Item = T;
    fn next(&mut self) -> Option<T> {
        match self {
            Self::Left(l) => l.next(),
            Self::Right(r) => r.next(),
        }
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            Self::Left(l) => l.size_hint(),
            Self::Right(r) => r.size_hint(),
        }
    }
}

impl<L, R, T> DoubleEndedIterator for EitherIter<L, R>
where
    L: DoubleEndedIterator<Item = T>,
    R: DoubleEndedIterator<Item = T>,
{
    fn next_back(&mut self) -> Option<T> {
        match self {
            Self::Left(l) => l.next_back(),
            Self::Right(r) => r.next_back(),
        }
    }
}

impl<L, R, T> ExactSizeIterator for EitherIter<L, R>
where
    L: ExactSizeIterator<Item = T>,
    R: ExactSizeIterator<Item = T>,
{
    fn len(&self) -> usize {
        match self {
            Self::Left(l) => l.len(),
            Self::Right(r) => r.len(),
        }
    }
}

/// Immutable lexicographically-sorted key array paired with a compact O(1)
/// hash table (`4B slot + 1B ctrl`, zero duplicate Strings). Preserves exact
/// `BTreeMap` iteration and serialization order while eliminating O(log N)
/// pointer-chasing on every `doc.nodes.get(id)` lookup.
struct FrozenKeyIndex {
    keys: Box<[String]>,
    hasher: FoldRandomState,
    table: HashTable<u32>,
}

impl FrozenKeyIndex {
    fn from_sorted_keys(keys: Vec<String>) -> Option<Self> {
        if keys.len() > u32::MAX as usize {
            return None;
        }
        let keys = keys.into_boxed_slice();
        let hasher = FoldRandomState::default();
        let mut table = HashTable::with_capacity(keys.len());
        for (slot, key) in keys.iter().enumerate() {
            let hash = hasher.hash_one(key.as_str());
            table.insert_unique(hash, slot as u32, |&existing| {
                hasher.hash_one(keys[existing as usize].as_str())
            });
        }
        Some(Self {
            keys,
            hasher,
            table,
        })
    }

    #[inline]
    fn get(&self, id: &str) -> Option<usize> {
        let hash = self.hasher.hash_one(id);
        self.table
            .find(hash, |&slot| self.keys[slot as usize].as_str() == id)
            .map(|&slot| slot as usize)
    }

    #[inline]
    fn get_key_value(&self, id: &str) -> Option<(&String, usize)> {
        let slot = self.get(id)?;
        Some((&self.keys[slot], slot))
    }

    #[inline]
    fn contains_key(&self, id: &str) -> bool {
        self.get(id).is_some()
    }

    #[inline]
    fn keys(&self) -> slice::Iter<'_, String> {
        self.keys.iter()
    }

    fn into_keys(self) -> std::vec::IntoIter<String> {
        self.keys.into_vec().into_iter()
    }
}

#[derive(Clone)]
pub struct DocumentNodes(Storage);

#[derive(Clone)]
enum Storage {
    Owned(BTreeMap<String, Node>),
    Shared {
        index: Arc<FrozenKeyIndex>,
        slots: Vector<Arc<Node>>,
        /// Cached `(spatial_count, repeat_count)` maintained in O(1) across
        /// `share`, `from_shared_subset`, `insert`, `set`, and `set_transform`.
        /// Cleared (`None`) on arbitrary `&mut Node` escapes.
        feature_counts: Option<(usize, usize)>,
    },
}

#[inline]
fn node_feature_flags(node: &Node) -> (usize, usize) {
    (
        usize::from(node.spatial.is_some()),
        usize::from(node.repeat.is_some()),
    )
}

impl DocumentNodes {
    pub(crate) fn share(&mut self) {
        let Storage::Owned(nodes) = &mut self.0 else {
            return;
        };
        if nodes.len() > u32::MAX as usize {
            return;
        }
        let mut keys = Vec::with_capacity(nodes.len());
        let mut slots = Vector::new();
        let (mut spatial, mut repeat) = (0usize, 0usize);
        for (key, node) in std::mem::take(nodes) {
            let (s, r) = node_feature_flags(&node);
            spatial += s;
            repeat += r;
            keys.push(key);
            slots.push_back(Arc::new(node));
        }
        let Some(index) = FrozenKeyIndex::from_sorted_keys(keys) else {
            return;
        };
        self.0 = Storage::Shared {
            index: Arc::new(index),
            slots,
            feature_counts: Some((spatial, repeat)),
        };
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn is_shared(&self) -> bool {
        matches!(self.0, Storage::Shared { .. })
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn shared_node(&self, id: &str) -> Option<&Arc<Node>> {
        let Storage::Shared { index, slots, .. } = &self.0 else {
            return None;
        };
        Some(&slots[index.get(id)?])
    }

    /// O(1) pointer equality test for COW diffing across both native and WASM.
    #[inline]
    pub(crate) fn ptr_eq_node(&self, other: &Self, id: &str) -> bool {
        let (
            Storage::Shared {
                index: a_idx,
                slots: a_slots,
                ..
            },
            Storage::Shared {
                index: b_idx,
                slots: b_slots,
                ..
            },
        ) = (&self.0, &other.0)
        else {
            return false;
        };
        let (Some(ai), Some(bi)) = (a_idx.get(id), b_idx.get(id)) else {
            return false;
        };
        Arc::ptr_eq(&a_slots[ai], &b_slots[bi])
    }

    /// O(1) check for whether any node in the map carries `spatial` or `repeat`
    /// features when the storage is shared and counts are valid, avoiding a full
    /// O(N) scan on every local property edit validation.
    pub(crate) fn has_spatial_and_repeat(&self) -> (bool, bool) {
        if let Storage::Shared {
            feature_counts: Some((spatial, repeat)),
            ..
        } = &self.0
        {
            return (*spatial > 0, *repeat > 0);
        }
        let (mut any_spatial, mut any_repeat) = (false, false);
        for node in self.values() {
            any_spatial |= node.spatial.is_some();
            any_repeat |= node.repeat.is_some();
            if any_spatial && any_repeat {
                break;
            }
        }
        (any_spatial, any_repeat)
    }

    /// Transform-only update that preserves the O(1) `feature_counts` cache.
    pub(crate) fn set_transform(&mut self, id: &str, transform: crate::math::Transform) -> bool {
        match &mut self.0 {
            Storage::Owned(map) => {
                let Some(node) = map.get_mut(id) else {
                    return false;
                };
                node.transform = transform;
                true
            }
            Storage::Shared { index, slots, .. } => {
                let Some(slot) = index.get(id) else {
                    return false;
                };
                Arc::make_mut(&mut slots[slot]).transform = transform;
                true
            }
        }
    }

    /// Rebuild the editor's ordered index only when the set of keys changes.
    /// Borrow keys until publication and carry over the original node Arcs.
    /// Imports and property-only patches keep their existing storage paths.
    pub(crate) fn structural_patch(
        &self,
        changes: &BTreeMap<String, Option<Node>>,
    ) -> Option<Self> {
        let Storage::Shared { index, slots, .. } = &self.0 else {
            return None;
        };
        if !changes
            .iter()
            .any(|(id, node)| index.contains_key(id) != node.is_some())
        {
            return None;
        }
        let mut next: BTreeMap<_, _> = index
            .keys()
            .map(String::as_str)
            .zip(slots.iter().cloned())
            .collect();
        for (id, value) in changes {
            if let Some(node) = value {
                next.insert(id.as_str(), Arc::new(node.clone()));
            } else {
                next.remove(id.as_str());
            }
        }
        Some(Self::from_shared_subset(next))
    }

    /// Freeze an ordered set of immutable payloads into a fresh index.
    pub(crate) fn from_shared_subset(nodes: BTreeMap<&str, Arc<Node>>) -> Self {
        if nodes.len() > u32::MAX as usize {
            return Self(Storage::Owned(
                nodes
                    .into_iter()
                    .map(|(id, node)| (id.to_owned(), Arc::unwrap_or_clone(node)))
                    .collect(),
            ));
        }
        let mut keys = Vec::with_capacity(nodes.len());
        let mut slots = Vector::new();
        let (mut spatial, mut repeat) = (0usize, 0usize);
        for (id, node) in nodes {
            let (s, r) = node_feature_flags(&node);
            spatial += s;
            repeat += r;
            keys.push(id.to_owned());
            slots.push_back(node);
        }
        let index = FrozenKeyIndex::from_sorted_keys(keys).expect("bounded key count");
        Self(Storage::Shared {
            index: Arc::new(index),
            slots,
            feature_counts: Some((spatial, repeat)),
        })
    }

    pub fn into_map(self) -> BTreeMap<String, Node> {
        match self.0 {
            Storage::Owned(nodes) => nodes,
            Storage::Shared { index, slots, .. } => {
                let values = slots.into_iter().map(Arc::unwrap_or_clone);
                match Arc::try_unwrap(index) {
                    Ok(keys) => keys.into_keys().zip(values).collect(),
                    Err(keys) => keys.keys().cloned().zip(values).collect(),
                }
            }
        }
    }

    // Structural edits still use the ordinary map; a successful installation
    // freezes the new topology. Do not keep removed keys or old node payloads.
    fn structural(&mut self) -> &mut BTreeMap<String, Node> {
        if !matches!(self.0, Storage::Owned(_)) {
            self.0 = Storage::Owned(std::mem::take(self).into_map());
        }
        let Storage::Owned(map) = &mut self.0 else {
            unreachable!()
        };
        map
    }

    pub fn len(&self) -> usize {
        match &self.0 {
            Storage::Owned(map) => map.len(),
            Storage::Shared { slots, .. } => slots.len(),
        }
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn clear(&mut self) {
        *self = Self::default();
    }
    pub fn keys(&self) -> impl DoubleEndedIterator<Item = &String> + ExactSizeIterator {
        match &self.0 {
            Storage::Owned(map) => EitherIter::Left(map.keys()),
            Storage::Shared { index, .. } => EitherIter::Right(index.keys()),
        }
    }
    pub fn values(&self) -> impl DoubleEndedIterator<Item = &Node> + ExactSizeIterator {
        match &self.0 {
            Storage::Owned(map) => EitherIter::Left(map.values()),
            Storage::Shared { slots, .. } => EitherIter::Right(slots.iter().map(Arc::as_ref)),
        }
    }
    pub fn into_values(self) -> impl DoubleEndedIterator<Item = Node> + ExactSizeIterator {
        match self.0 {
            Storage::Owned(map) => EitherIter::Left(map.into_values()),
            Storage::Shared { slots, .. } => {
                EitherIter::Right(slots.into_iter().map(Arc::unwrap_or_clone))
            }
        }
    }
    pub fn values_mut(&mut self) -> impl DoubleEndedIterator<Item = &mut Node> + ExactSizeIterator {
        match &mut self.0 {
            Storage::Owned(map) => EitherIter::Left(map.values_mut()),
            Storage::Shared {
                slots,
                feature_counts,
                ..
            } => {
                *feature_counts = None;
                EitherIter::Right(slots.iter_mut().map(Arc::make_mut))
            }
        }
    }
    pub fn iter(&self) -> <&Self as IntoIterator>::IntoIter {
        self.into_iter()
    }
    pub fn get(&self, id: &str) -> Option<&Node> {
        match &self.0 {
            Storage::Owned(map) => map.get(id),
            Storage::Shared { index, slots, .. } => Some(slots[index.get(id)?].as_ref()),
        }
    }
    pub fn get_key_value(&self, id: &str) -> Option<(&String, &Node)> {
        match &self.0 {
            Storage::Owned(map) => map.get_key_value(id),
            Storage::Shared { index, slots, .. } => {
                let (key, slot) = index.get_key_value(id)?;
                Some((key, slots[slot].as_ref()))
            }
        }
    }
    pub fn get_mut(&mut self, id: &str) -> Option<&mut Node> {
        match &mut self.0 {
            Storage::Owned(map) => map.get_mut(id),
            Storage::Shared {
                index,
                slots,
                feature_counts,
            } => {
                let slot = index.get(id)?;
                *feature_counts = None;
                Some(Arc::make_mut(&mut slots[slot]))
            }
        }
    }
    pub fn contains_key(&self, id: &str) -> bool {
        match &self.0 {
            Storage::Owned(map) => map.contains_key(id),
            Storage::Shared { index, .. } => index.contains_key(id),
        }
    }
    pub fn insert(&mut self, id: String, node: Node) -> Option<Node> {
        if let Storage::Shared {
            index,
            slots,
            feature_counts,
        } = &mut self.0
            && let Some(slot) = index.get(&id)
        {
            let (new_s, new_r) = node_feature_flags(&node);
            let prev = std::mem::replace(&mut slots[slot], Arc::new(node));
            if let Some((spatial, repeat)) = feature_counts {
                let (old_s, old_r) = node_feature_flags(&prev);
                *spatial = *spatial + new_s - old_s;
                *repeat = *repeat + new_r - old_r;
            }
            return Some(Arc::unwrap_or_clone(prev));
        }
        self.structural().insert(id, node)
    }
    /// A patch already owns the prior snapshot. Never unwrap or clone the
    /// replaced payload just to return it to a caller that will discard it.
    pub(crate) fn set(&mut self, id: &str, node: Node) {
        if let Storage::Shared {
            index,
            slots,
            feature_counts,
        } = &mut self.0
            && let Some(slot) = index.get(id)
        {
            if let Some((spatial, repeat)) = feature_counts {
                let (old_s, old_r) = node_feature_flags(&slots[slot]);
                let (new_s, new_r) = node_feature_flags(&node);
                *spatial = *spatial + new_s - old_s;
                *repeat = *repeat + new_r - old_r;
            }
            slots[slot] = Arc::new(node);
            return;
        }
        self.structural().insert(id.to_owned(), node);
    }
    pub fn remove(&mut self, id: &str) -> Option<Node> {
        if !self.contains_key(id) {
            return None;
        }
        self.structural().remove(id)
    }
    pub fn retain(&mut self, f: impl FnMut(&String, &mut Node) -> bool) {
        self.structural().retain(f);
    }

    /// Fast diff between two node maps, skipping unchanged shared slots by
    /// `Arc::ptr_eq` when both snapshots share the same frozen key index.
    pub(crate) fn diff_between(&self, after: &Self) -> BTreeMap<String, Option<Node>> {
        let mut out = BTreeMap::new();
        if let (
            Storage::Shared {
                index: before_index,
                slots: before_slots,
                ..
            },
            Storage::Shared {
                index: after_index,
                slots: after_slots,
                ..
            },
        ) = (&self.0, &after.0)
            && Arc::ptr_eq(before_index, after_index)
        {
            for (id, (before_node, after_node)) in after_index
                .keys()
                .zip(before_slots.iter().zip(after_slots.iter()))
            {
                if !Arc::ptr_eq(before_node, after_node) && before_node != after_node {
                    out.insert(id.clone(), Some((**after_node).clone()));
                }
            }
            return out;
        }
        for (id, node) in after {
            if self.get(id) != Some(node) {
                out.insert(id.clone(), Some(node.clone()));
            }
        }
        for id in self.keys() {
            if !after.contains_key(id) {
                out.insert(id.clone(), None);
            }
        }
        out
    }
}

impl Default for DocumentNodes {
    fn default() -> Self {
        Self(Storage::Owned(BTreeMap::new()))
    }
}
impl From<BTreeMap<String, Node>> for DocumentNodes {
    fn from(nodes: BTreeMap<String, Node>) -> Self {
        Self(Storage::Owned(nodes))
    }
}
impl<const N: usize> From<[(String, Node); N]> for DocumentNodes {
    fn from(nodes: [(String, Node); N]) -> Self {
        Self::from(BTreeMap::from(nodes))
    }
}
impl FromIterator<(String, Node)> for DocumentNodes {
    fn from_iter<I: IntoIterator<Item = (String, Node)>>(iter: I) -> Self {
        Self::from(iter.into_iter().collect::<BTreeMap<_, _>>())
    }
}
impl Extend<(String, Node)> for DocumentNodes {
    fn extend<I: IntoIterator<Item = (String, Node)>>(&mut self, iter: I) {
        for (id, node) in iter {
            self.insert(id, node);
        }
    }
}
impl Index<&str> for DocumentNodes {
    type Output = Node;
    fn index(&self, id: &str) -> &Node {
        self.get(id).expect("no entry found for key")
    }
}
impl IntoIterator for DocumentNodes {
    type Item = (String, Node);
    type IntoIter = btree_map::IntoIter<String, Node>;
    fn into_iter(self) -> Self::IntoIter {
        self.into_map().into_iter()
    }
}
impl<'a> IntoIterator for &'a DocumentNodes {
    type Item = (&'a String, &'a Node);
    type IntoIter = EitherIter<
        btree_map::Iter<'a, String, Node>,
        std::iter::Zip<
            slice::Iter<'a, String>,
            std::iter::Map<im::vector::Iter<'a, Arc<Node>>, fn(&'a Arc<Node>) -> &'a Node>,
        >,
    >;
    fn into_iter(self) -> Self::IntoIter {
        match &self.0 {
            Storage::Owned(map) => EitherIter::Left(map.iter()),
            Storage::Shared { index, slots, .. } => EitherIter::Right(
                index
                    .keys()
                    .zip(slots.iter().map(Arc::as_ref as fn(&Arc<Node>) -> &Node)),
            ),
        }
    }
}
impl<'a> IntoIterator for &'a mut DocumentNodes {
    type Item = (&'a String, &'a mut Node);
    type IntoIter = EitherIter<
        btree_map::IterMut<'a, String, Node>,
        std::iter::Zip<
            slice::Iter<'a, String>,
            std::iter::Map<
                im::vector::IterMut<'a, Arc<Node>>,
                fn(&'a mut Arc<Node>) -> &'a mut Node,
            >,
        >,
    >;
    fn into_iter(self) -> Self::IntoIter {
        match &mut self.0 {
            Storage::Owned(map) => EitherIter::Left(map.iter_mut()),
            Storage::Shared {
                index,
                slots,
                feature_counts,
            } => {
                *feature_counts = None;
                EitherIter::Right(
                    index.keys().zip(
                        slots
                            .iter_mut()
                            .map(Arc::make_mut as fn(&mut Arc<Node>) -> &mut Node),
                    ),
                )
            }
        }
    }
}
impl PartialEq for DocumentNodes {
    fn eq(&self, other: &Self) -> bool {
        if self.len() != other.len() {
            return false;
        }
        if let (
            Storage::Shared {
                index: a_idx,
                slots: a_slots,
                ..
            },
            Storage::Shared {
                index: b_idx,
                slots: b_slots,
                ..
            },
        ) = (&self.0, &other.0)
            && Arc::ptr_eq(a_idx, b_idx)
        {
            return a_slots
                .iter()
                .zip(b_slots.iter())
                .all(|(a, b)| Arc::ptr_eq(a, b) || a == b);
        }
        self.iter().eq(other.iter())
    }
}
impl fmt::Debug for DocumentNodes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_map().entries(self).finish()
    }
}
impl Serialize for DocumentNodes {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(self)
    }
}
impl<'de> Deserialize<'de> for DocumentNodes {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        BTreeMap::deserialize(d).map(Self::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rect(id: &str, width: f64) -> Node {
        serde_json::from_value(json!({
            "id": id,
            "kind": "rectangle",
            "width": width,
            "height": 10.0
        }))
        .unwrap()
    }

    #[test]
    fn frozen_key_index_matches_owned_btree_order_lookups_mutations_and_diffs() {
        let mut owned = DocumentNodes::default();
        for (id, w) in [("z", 1.0), ("a", 2.0), ("m", 3.0), ("b", 4.0)] {
            owned.insert(id.to_owned(), rect(id, w));
        }
        let mut shared = owned.clone();
        shared.share();
        assert_eq!(owned, shared);
        assert_eq!(
            owned.keys().cloned().collect::<Vec<_>>(),
            shared.keys().cloned().collect::<Vec<_>>()
        );
        assert_eq!(
            serde_json::to_string(&owned).unwrap(),
            serde_json::to_string(&shared).unwrap()
        );
        for id in ["a", "b", "m", "z"] {
            assert_eq!(shared.get(id), owned.get(id));
            assert!(shared.contains_key(id));
        }
        assert!(shared.get("missing").is_none());
        assert!(!shared.contains_key("missing"));

        let mut updated = shared.clone();
        updated.get_mut("m").unwrap().width = 99.0;
        updated.set("b", rect("b", 44.0));
        let diff = shared.diff_between(&updated);
        assert_eq!(diff.keys().cloned().collect::<Vec<_>>(), vec!["b", "m"]);
        assert_eq!(diff["m"].as_ref().unwrap().width, 99.0);
        assert_eq!(diff["b"].as_ref().unwrap().width, 44.0);

        let patched = updated
            .structural_patch(&BTreeMap::from([
                ("c".to_owned(), Some(rect("c", 7.0))),
                ("z".to_owned(), None),
            ]))
            .expect("structural key change rebuilds frozen index");
        assert_eq!(
            patched.keys().cloned().collect::<Vec<_>>(),
            vec!["a", "b", "c", "m"]
        );
        assert_eq!(patched.get("c").unwrap().width, 7.0);
        assert!(patched.get("z").is_none());
        assert_eq!(patched.clone().into_map().len(), 4);
    }

    #[test]
    fn shared_feature_counts_match_full_scan_across_mutations() {
        let mut nodes = DocumentNodes::default();
        nodes.insert("a".into(), rect("a", 10.0));
        nodes.insert("b".into(), rect("b", 20.0));
        nodes.share();
        assert_eq!(nodes.has_spatial_and_repeat(), (false, false));

        // set_transform preserves the cached counts without invalidation.
        assert!(nodes.set_transform("a", crate::math::Transform([1., 0., 0., 1., 5., 7.])));
        assert_eq!(nodes.has_spatial_and_repeat(), (false, false));
        assert!(matches!(
            nodes.0,
            Storage::Shared {
                feature_counts: Some((0, 0)),
                ..
            }
        ));

        let mut spatial_node = rect("a", 10.0);
        spatial_node.spatial = Some(Box::new(crate::spatial::SpatialEffects {
            pose: None,
            perspective: None,
            preserve3d: true,
        }));
        nodes.set("a", spatial_node);
        assert_eq!(nodes.has_spatial_and_repeat(), (true, false));

        let mut repeat_node = rect("b", 20.0);
        repeat_node.repeat = Some(Box::new(crate::repeat::Repeat {
            count: 2,
            translation: crate::math::Point::new(10.0, 0.0),
            pivot: crate::math::Point::new(0.0, 0.0),
            rotation: 0.0,
            scale: crate::math::Point::new(1.0, 1.0),
        }));
        nodes.insert("b".into(), repeat_node);
        assert_eq!(nodes.has_spatial_and_repeat(), (true, true));

        // Removing spatial via set decrements count accurately back to 0.
        nodes.set("a", rect("a", 10.0));
        assert_eq!(nodes.has_spatial_and_repeat(), (false, true));

        // Arbitrary get_mut clears cache and falls back accurately to scan.
        nodes.get_mut("b").unwrap().repeat = None;
        assert_eq!(nodes.has_spatial_and_repeat(), (false, false));
    }
}
