//! Importers build ordinary ordered maps. An installed editable scene can freeze
//! its keys once; snapshots then share that index and a persistent vector of
//! immutable node payloads. A property change replaces a slot, never the index.
use super::Node;
use im::Vector;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::{
    collections::{BTreeMap, btree_map},
    fmt,
    ops::Index,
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

#[derive(Clone)]
pub struct DocumentNodes(Storage);

#[derive(Clone)]
enum Storage {
    Owned(BTreeMap<String, Node>),
    Shared {
        index: Arc<BTreeMap<String, usize>>,
        slots: Vector<Arc<Node>>,
    },
}

impl DocumentNodes {
    pub(crate) fn share(&mut self) {
        let Storage::Owned(nodes) = &mut self.0 else {
            return;
        };
        let mut slots = Vector::new();
        let index = std::mem::take(nodes)
            .into_iter()
            .map(|(key, node)| {
                let slot = slots.len();
                slots.push_back(Arc::new(node));
                (key, slot)
            })
            .collect();
        self.0 = Storage::Shared {
            index: Arc::new(index),
            slots,
        };
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn is_shared(&self) -> bool {
        matches!(self.0, Storage::Shared { .. })
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn shared_node(&self, id: &str) -> Option<&Arc<Node>> {
        let Storage::Shared { index, slots } = &self.0 else {
            return None;
        };
        Some(&slots[*index.get(id)?])
    }

    /// Rebuild the editor's ordered index only when the set of keys changes.
    /// Borrow keys until publication and carry over the original node Arcs.
    /// Imports and property-only patches keep their existing storage paths.
    pub(crate) fn structural_patch(&self, changes: &BTreeMap<String, Option<Node>>) -> Option<Self> {
        let Storage::Shared { index, slots } = &self.0 else {
            return None;
        };
        if !changes.iter().any(|(id, node)| index.contains_key(id) != node.is_some()) {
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
        let mut slots = Vector::new();
        let index = nodes
            .into_iter()
            .map(|(id, node)| {
                let slot = slots.len();
                slots.push_back(node);
                (id.to_owned(), slot)
            })
            .collect();
        Self(Storage::Shared {
            index: Arc::new(index),
            slots,
        })
    }

    pub fn into_map(self) -> BTreeMap<String, Node> {
        match self.0 {
            Storage::Owned(nodes) => nodes,
            Storage::Shared { index, slots } => {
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
            Storage::Shared { slots, .. } => EitherIter::Right(slots.iter_mut().map(Arc::make_mut)),
        }
    }
    pub fn iter(&self) -> <&Self as IntoIterator>::IntoIter {
        self.into_iter()
    }
    pub fn get(&self, id: &str) -> Option<&Node> {
        match &self.0 {
            Storage::Owned(map) => map.get(id),
            Storage::Shared { index, slots } => Some(slots[*index.get(id)?].as_ref()),
        }
    }
    pub fn get_mut(&mut self, id: &str) -> Option<&mut Node> {
        match &mut self.0 {
            Storage::Owned(map) => map.get_mut(id),
            Storage::Shared { index, slots } => Some(Arc::make_mut(&mut slots[*index.get(id)?])),
        }
    }
    pub fn contains_key(&self, id: &str) -> bool {
        match &self.0 {
            Storage::Owned(map) => map.contains_key(id),
            Storage::Shared { index, .. } => index.contains_key(id),
        }
    }
    pub fn insert(&mut self, id: String, node: Node) -> Option<Node> {
        if let Storage::Shared { index, slots } = &mut self.0
            && let Some(&slot) = index.get(&id)
        {
            return Some(Arc::unwrap_or_clone(std::mem::replace(
                &mut slots[slot],
                Arc::new(node),
            )));
        }
        self.structural().insert(id, node)
    }
    /// Remove and replace committed entries. A frozen snapshot rebuilds only
    /// its shared index and keeps untouched node payloads shared with its
    /// authored owner instead of deep-cloning every unrelated page.
    pub(crate) fn replace_entries(
        &mut self,
        removed: impl IntoIterator<Item = String>,
        replacements: impl IntoIterator<Item = (String, Node)>,
    ) {
        if let Storage::Shared { index, slots } = &self.0 {
            let mut map: BTreeMap<String, Arc<Node>> = index
                .keys()
                .zip(slots.iter())
                .map(|(key, node)| (key.clone(), Arc::clone(node)))
                .collect();
            for id in removed {
                map.remove(&id);
            }
            for (id, node) in replacements {
                map.insert(id, Arc::new(node));
            }
            let mut next_slots = Vector::new();
            let next_index: BTreeMap<String, usize> = map
                .into_iter()
                .map(|(key, node)| {
                    let slot = next_slots.len();
                    next_slots.push_back(node);
                    (key, slot)
                })
                .collect();
            self.0 = Storage::Shared {
                index: Arc::new(next_index),
                slots: next_slots,
            };
            return;
        }
        for id in removed {
            self.remove(&id);
        }
        for (id, node) in replacements {
            self.insert(id, node);
        }
    }
    /// A patch already owns the prior snapshot. Never unwrap or clone the
    /// replaced payload just to return it to a caller that will discard it.
    pub(crate) fn set(&mut self, id: &str, node: Node) {
        if let Storage::Shared { index, slots } = &mut self.0
            && let Some(&slot) = index.get(id)
        {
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
            },
            Storage::Shared {
                index: after_index,
                slots: after_slots,
            },
        ) = (&self.0, &after.0)
            && Arc::ptr_eq(before_index, after_index)
        {
            for (id, (before_node, after_node)) in
                after_index.keys().zip(before_slots.iter().zip(after_slots.iter()))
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
            btree_map::Keys<'a, String, usize>,
            std::iter::Map<im::vector::Iter<'a, Arc<Node>>, fn(&'a Arc<Node>) -> &'a Node>,
        >,
    >;
    fn into_iter(self) -> Self::IntoIter {
        match &self.0 {
            Storage::Owned(map) => EitherIter::Left(map.iter()),
            Storage::Shared { index, slots } => EitherIter::Right(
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
            btree_map::Keys<'a, String, usize>,
            std::iter::Map<
                im::vector::IterMut<'a, Arc<Node>>,
                fn(&'a mut Arc<Node>) -> &'a mut Node,
            >,
        >,
    >;
    fn into_iter(self) -> Self::IntoIter {
        match &mut self.0 {
            Storage::Owned(map) => EitherIter::Left(map.iter_mut()),
            Storage::Shared { index, slots } => EitherIter::Right(
                index.keys().zip(
                    slots
                        .iter_mut()
                        .map(Arc::make_mut as fn(&mut Arc<Node>) -> &mut Node),
                ),
            ),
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
            },
            Storage::Shared {
                index: b_idx,
                slots: b_slots,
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
