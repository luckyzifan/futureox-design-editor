//! Bounded pure-geometry memo with O(1) intrusive slab LRU. Complete f64 operand
//! keys authorize reuse across resolutions; no document authority, quantization,
//! or changed tolerance.
use crate::{
    boolean::{OperandOperation, Operation},
    math::Transform,
    path::{Command, Path},
    scene::Network,
};
use foldhash::HashMap;
use std::sync::Arc;

enum Value {
    Network(Arc<Network>),
    Geometry(Arc<crate::vector_geometry::VectorGeometry>),
}

struct Slot {
    key: Arc<[u64]>,
    value: Value,
    bytes: usize,
    prev: Option<usize>,
    next: Option<usize>,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// Maps operand keys to indices in `slots` (single hash lookup per access).
    index: HashMap<Arc<[u64]>, usize>,
    slots: Vec<Option<Slot>>,
    free_slots: Vec<usize>,
    /// Most-recently-used slot.
    head: Option<usize>,
    /// Least-recently-used slot (eviction victim).
    tail: Option<usize>,
    bytes: usize,
    pub hits: usize,
}

impl Cache {
    pub fn key(inputs: &[(Path, Transform, bool)], op: Operation) -> Vec<u64> {
        Self::key_with_operands(inputs, op, None)
    }

    pub fn key_with_operands(
        inputs: &[(Path, Transform, bool)],
        op: Operation,
        operand_ops: Option<&[OperandOperation]>,
    ) -> Vec<u64> {
        let _span = crate::drag_profile::Span::boolean_key();
        let extra = operand_ops.map_or(0, |ops| 1 + ops.len());
        let estimated_words: usize = 2 + extra + inputs
            .iter()
            .map(|(path, _, _)| 8 + path.commands.len() * 4)
            .sum::<usize>();
        let mut words = Vec::with_capacity(estimated_words);
        let op_tag = match op {
            Operation::Union => 0,
            Operation::Subtract => 1,
            Operation::Intersect => 2,
            Operation::Exclude => 3,
            Operation::CompoundNonzero => 4,
            Operation::CompoundEvenodd => 5,
        };
        if let Some(ops) = operand_ops {
            words.push(100 + op_tag);
            words.push(ops.len() as u64);
            for operand_op in ops {
                words.push(match operand_op {
                    OperandOperation::None => 0,
                    OperandOperation::Union => 1,
                    OperandOperation::Subtract => 2,
                    OperandOperation::Intersect => 3,
                    OperandOperation::Exclude => 4,
                });
            }
        } else {
            words.push(op_tag);
        }
        words.push(inputs.len() as u64);
        for (path, m, rule) in inputs {
            words.extend(m.0.map(f64::to_bits));
            words.push(*rule as u64);
            words.push(path.commands.len() as u64);
            for command in &path.commands {
                match *command {
                    Command::Move(p) => {
                        words.push(0);
                        words.extend([p.x, p.y].map(f64::to_bits));
                    }
                    Command::Line(p) => {
                        words.push(1);
                        words.extend([p.x, p.y].map(f64::to_bits));
                    }
                    Command::Quad(a, p) => {
                        words.push(2);
                        words.extend([a.x, a.y, p.x, p.y].map(f64::to_bits));
                    }
                    Command::Cubic(a, b, p) => {
                        words.push(3);
                        words.extend([a.x, a.y, b.x, b.y, p.x, p.y].map(f64::to_bits));
                    }
                    Command::Arc {
                        center,
                        radius,
                        start,
                        sweep,
                    } => {
                        words.push(4);
                        words.extend(
                            [center.x, center.y, radius.x, radius.y, start, sweep]
                                .map(f64::to_bits),
                        );
                    }
                    Command::SmoothCorner(c) => {
                        words.push(5);
                        words.extend([c.center.x, c.center.y, c.radius, c.power].map(f64::to_bits));
                        words.push(c.quadrant as u64);
                    }
                    Command::Close => words.push(6),
                }
            }
        }
        words
    }

    fn unlink(&mut self, slot_idx: usize) {
        let (prev, next) = {
            let slot = self.slots[slot_idx].as_mut().expect("live LRU slot");
            let links = (slot.prev, slot.next);
            slot.prev = None;
            slot.next = None;
            links
        };
        if let Some(p) = prev {
            self.slots[p].as_mut().expect("prev slot").next = next;
        } else {
            self.head = next;
        }
        if let Some(n) = next {
            self.slots[n].as_mut().expect("next slot").prev = prev;
        } else {
            self.tail = prev;
        }
    }

    fn push_front(&mut self, slot_idx: usize) {
        let old_head = self.head;
        {
            let slot = self.slots[slot_idx].as_mut().expect("live LRU slot");
            slot.prev = None;
            slot.next = old_head;
        }
        if let Some(h) = old_head {
            self.slots[h].as_mut().expect("head slot").prev = Some(slot_idx);
        } else {
            self.tail = Some(slot_idx);
        }
        self.head = Some(slot_idx);
    }

    #[inline]
    fn move_to_front(&mut self, slot_idx: usize) {
        if self.head != Some(slot_idx) {
            self.unlink(slot_idx);
            self.push_front(slot_idx);
        }
    }

    fn remove_slot(&mut self, slot_idx: usize) {
        self.unlink(slot_idx);
        if let Some(slot) = self.slots[slot_idx].take() {
            self.index.remove(&slot.key);
            self.bytes -= slot.bytes;
            self.free_slots.push(slot_idx);
        }
    }

    pub fn get(&mut self, key: &[u64]) -> Option<Arc<Network>> {
        let slot_idx = *self.index.get(key)?;
        if !matches!(
            self.slots[slot_idx].as_ref().map(|s| &s.value),
            Some(Value::Network(_))
        ) {
            return None;
        }
        self.move_to_front(slot_idx);
        self.hits = self.hits.saturating_add(1);
        let Some(Value::Network(value)) = self.slots[slot_idx].as_ref().map(|s| &s.value) else {
            return None;
        };
        let _span = crate::drag_profile::Span::boolean_hit();
        Some(Arc::clone(value))
    }

    pub fn get_geometry(
        &mut self,
        key: &[u64],
    ) -> Option<Arc<crate::vector_geometry::VectorGeometry>> {
        let slot_idx = *self.index.get(key)?;
        if !matches!(
            self.slots[slot_idx].as_ref().map(|s| &s.value),
            Some(Value::Geometry(_))
        ) {
            return None;
        }
        self.move_to_front(slot_idx);
        self.hits = self.hits.saturating_add(1);
        let Some(Value::Geometry(value)) = self.slots[slot_idx].as_ref().map(|s| &s.value) else {
            return None;
        };
        let _span = crate::drag_profile::Span::boolean_hit();
        Some(Arc::clone(value))
    }

    pub fn insert_geometry(
        &mut self,
        key: Vec<u64>,
        value: Arc<crate::vector_geometry::VectorGeometry>,
    ) {
        let bytes = key.capacity() * 8
            + (value.fill.capacity() + value.stroke.as_ref().map_or(0, Vec::capacity))
                * std::mem::size_of::<crate::vector_geometry::Curve>()
            + value.fill_rule.capacity()
            + 256;
        self.admit(key, Value::Geometry(value), bytes);
    }

    fn admit(&mut self, key: Vec<u64>, value: Value, bytes: usize) {
        const LIMIT: usize = 8 * 1024 * 1024;
        if bytes > LIMIT {
            return;
        }
        let key: Arc<[u64]> = key.into();
        if let Some(&existing_idx) = self.index.get(&key) {
            self.remove_slot(existing_idx);
        }
        while self.index.len() >= 1024 || self.bytes + bytes > LIMIT {
            let Some(victim_idx) = self.tail else {
                break;
            };
            self.remove_slot(victim_idx);
        }
        let slot = Slot {
            key: Arc::clone(&key),
            value,
            bytes,
            prev: None,
            next: None,
        };
        let slot_idx = if let Some(free) = self.free_slots.pop() {
            self.slots[free] = Some(slot);
            free
        } else {
            let idx = self.slots.len();
            self.slots.push(Some(slot));
            idx
        };
        self.bytes += bytes;
        self.index.insert(key, slot_idx);
        self.push_front(slot_idx);
    }

    pub fn insert(&mut self, key: Vec<u64>, value: Arc<Network>) {
        // Charge owned geometry and strings, not JSON length (short numbers
        // can serialize to fewer bytes than their in-memory representation).
        let geometry = value.vertices.len() * std::mem::size_of::<crate::scene::Vertex>()
            + value.vertices.iter().map(|v| v.id.len()).sum::<usize>()
            + value.edges.len() * std::mem::size_of::<crate::scene::Edge>()
            + value
                .edges
                .iter()
                .map(|e| e.id.len() + e.from.len() + e.to.len())
                .sum::<usize>()
            + value.filled_faces.as_ref().map_or(0, |faces| {
                faces.len() * std::mem::size_of::<Vec<String>>()
                    + faces
                        .iter()
                        .map(|face| {
                            face.len() * std::mem::size_of::<String>()
                                + face.iter().map(String::len).sum::<usize>()
                        })
                        .sum::<usize>()
            })
            + value.fill_rule.len();
        let size = key.capacity() * 8 + geometry + 256;
        self.admit(key, Value::Network(value), size);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_preserve_order_fill_rules_phase_and_signed_zero() {
        let p = Path {
            commands: vec![
                Command::Move(crate::math::Point::new(0., 0.)),
                Command::Close,
            ],
            ..Path::default()
        };
        let input = vec![(p, Transform::default(), true)];
        let key = Cache::key(&input, Operation::Union);
        let mut changed = input.clone();
        changed[0].1.0[4] = -0.;
        assert_ne!(key, Cache::key(&changed, Operation::Union));
        changed = input.clone();
        changed[0].2 = false;
        assert_ne!(key, Cache::key(&changed, Operation::Union));
        assert_ne!(key, Cache::key(&input, Operation::Subtract));
    }

    #[test]
    fn intrusive_lru_evicts_least_recently_used_and_preserves_touched_entries() {
        let mut cache = Cache::default();
        let empty = Arc::new(Network {
            filled_faces: None,
            curve_modes: None,
            vertices: Vec::new(),
            edges: Vec::new(),
            fill_rule: "evenodd".into(),
        });
        for i in 0..1024_u64 {
            cache.insert(vec![i], Arc::clone(&empty));
        }
        // Touch oldest entry `0` so `1` becomes the LRU victim.
        assert!(cache.get(&[0]).is_some());
        assert_eq!(cache.hits, 1);
        cache.insert(vec![9999], Arc::clone(&empty));
        assert!(cache.get(&[0]).is_some());
        assert!(cache.get(&[1]).is_none());
        assert!(cache.get(&[9999]).is_some());
        assert_eq!(cache.index.len(), 1024);
    }
}
