//! Bounded second-chance cache. Callers hold a shared RwLock for hits and an
//! exclusive lock for insertion/eviction. Hits never allocate or mutate the
//! lookup/order tables; relaxed atomics only track eviction hints and stats.
//!
//! Keys are owned exactly once in a dense slot array (`slots`) and referenced
//! by 32-bit slot indices in both the eviction queue (`order`) and an
//! open-addressed linear-probing index (`table`) maintained with Knuth TAOCP
//! Vol. 3 §6.4 Algorithm R backward-shift deletion (zero tombstones, zero
//! key cloning, and zero key re-hashing on eviction or resize).
use foldhash::quality::RandomState;
use std::{
    borrow::Borrow,
    collections::VecDeque,
    hash::{BuildHasher, Hash},
    sync::{
        Arc,
        atomic::{AtomicU8, AtomicU64, AtomicUsize, Ordering},
    },
};

const MAX_FREQ: u8 = 3;
const EMPTY_SLOT: u32 = u32::MAX;
const HIT_SHARDS: usize = 8;
#[repr(align(128))]
struct PaddedAtomicU64(AtomicU64);
static NEXT_HIT_SHARD: AtomicUsize = AtomicUsize::new(0);
thread_local! {
    static HIT_SHARD: usize = NEXT_HIT_SHARD.fetch_add(1, Ordering::Relaxed) % HIT_SHARDS;
}
#[inline]
fn hit_shard() -> usize {
    HIT_SHARD.with(|shard| *shard)
}

struct Entry<K, V> {
    key: K,
    hash: u64,
    value: Arc<V>,
    frequency: AtomicU8,
    bytes: usize,
}
impl<K, V> Entry<K, V> {
    // Approximate eviction credit. Readers can share the lock. Saturated
    // entries need no further writes to the per-entry counter.
    fn touch(&self) {
        let seen = self.frequency.load(Ordering::Relaxed);
        if seen < MAX_FREQ {
            let _ = self
                .frequency
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                    (n < MAX_FREQ).then_some(n + 1)
                });
        }
    }
}

pub struct ReadCache<K, V> {
    hasher: RandomState,
    table: Vec<u32>,
    slots: Vec<Option<Entry<K, V>>>,
    free: Vec<u32>,
    order: VecDeque<u32>,
    len: usize,
    bytes: usize,
    hits: [PaddedAtomicU64; HIT_SHARDS],
    limit: usize,
    capacity: usize,
}

impl<K: Eq + Hash, V> ReadCache<K, V> {
    pub fn new(limit: usize, capacity: usize) -> Self {
        Self {
            hasher: RandomState::default(),
            table: Vec::new(),
            slots: Vec::new(),
            free: Vec::new(),
            order: VecDeque::new(),
            len: 0,
            bytes: 0,
            hits: std::array::from_fn(|_| PaddedAtomicU64(AtomicU64::new(0))),
            limit,
            capacity,
        }
    }

    #[inline]
    fn hash_key<Q: Hash + ?Sized>(&self, key: &Q) -> u64 {
        self.hasher.hash_one(key)
    }

    fn find_slot<Q: Eq + Hash + ?Sized>(&self, key: &Q, hash: u64) -> Option<usize>
    where
        K: Borrow<Q>,
    {
        if self.table.is_empty() {
            return None;
        }
        let mask = self.table.len() - 1;
        let mut probe = (hash as usize) & mask;
        loop {
            let slot_idx = self.table[probe];
            if slot_idx == EMPTY_SLOT {
                return None;
            }
            let entry = self.slots[slot_idx as usize]
                .as_ref()
                .expect("table points to live cache slot");
            if entry.hash == hash && entry.key.borrow() == key {
                return Some(slot_idx as usize);
            }
            probe = (probe + 1) & mask;
        }
    }

    fn ensure_table_capacity(&mut self, desired_entries: usize) {
        let min_buckets = desired_entries.saturating_mul(2).max(8);
        if self.table.len() >= min_buckets {
            return;
        }
        let new_len = min_buckets.next_power_of_two();
        let mask = new_len - 1;
        let mut next = vec![EMPTY_SLOT; new_len];
        for (slot_idx, slot) in self.slots.iter().enumerate() {
            let Some(entry) = slot.as_ref() else {
                continue;
            };
            let mut probe = (entry.hash as usize) & mask;
            while next[probe] != EMPTY_SLOT {
                probe = (probe + 1) & mask;
            }
            next[probe] = slot_idx as u32;
        }
        self.table = next;
    }

    fn table_insert(&mut self, slot_idx: u32, hash: u64) {
        let mask = self.table.len() - 1;
        let mut probe = (hash as usize) & mask;
        while self.table[probe] != EMPTY_SLOT {
            probe = (probe + 1) & mask;
        }
        self.table[probe] = slot_idx;
    }

    /// Knuth TAOCP Vol. 3 §6.4 Algorithm R: remove `slot_idx` from the linear
    /// probing table by backward-shifting displaced followers without leaving
    /// tombstones or recomputing any key hashes.
    fn table_remove(&mut self, slot_idx: u32, hash: u64) {
        let mask = self.table.len() - 1;
        let mut i = (hash as usize) & mask;
        loop {
            let current = self.table[i];
            debug_assert_ne!(current, EMPTY_SLOT, "resident slot missing from index");
            if current == slot_idx {
                break;
            }
            i = (i + 1) & mask;
        }
        let mut j = i;
        loop {
            j = (j + 1) & mask;
            let next_slot = self.table[j];
            if next_slot == EMPTY_SLOT {
                self.table[i] = EMPTY_SLOT;
                return;
            }
            let home = (self.slots[next_slot as usize]
                .as_ref()
                .expect("table points to live cache slot")
                .hash as usize)
                & mask;
            if (i.wrapping_sub(home) & mask) < (j.wrapping_sub(home) & mask) {
                self.table[i] = next_slot;
                i = j;
            }
        }
    }

    pub fn get<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> Option<Arc<V>>
    where
        K: Borrow<Q>,
    {
        let hash = self.hash_key(key);
        let slot_idx = self.find_slot(key, hash)?;
        let entry = self.slots[slot_idx].as_ref().expect("located cache slot");
        entry.touch();
        self.hits[hit_shard()].0.fetch_add(1, Ordering::Relaxed);
        Some(entry.value.clone())
    }

    /// Zero-allocation lookup using any borrowed key `Q` whose `Hash` output
    /// matches `K` and whose equality is supplied by `eq(stored, query)`.
    #[inline]
    pub fn get_with<Q: Hash + ?Sized>(
        &self,
        key: &Q,
        eq: impl Fn(&K, &Q) -> bool,
    ) -> Option<Arc<V>> {
        if self.table.is_empty() {
            return None;
        }
        let hash = self.hash_key(key);
        let mask = self.table.len() - 1;
        let mut probe = (hash as usize) & mask;
        loop {
            let slot_idx = self.table[probe];
            if slot_idx == EMPTY_SLOT {
                return None;
            }
            let entry = self.slots[slot_idx as usize]
                .as_ref()
                .expect("table points to live cache slot");
            if entry.hash == hash && eq(&entry.key, key) {
                entry.touch();
                self.hits[hit_shard()].0.fetch_add(1, Ordering::Relaxed);
                return Some(Arc::clone(&entry.value));
            }
            probe = (probe + 1) & mask;
        }
    }

    pub fn insert(&mut self, key: K, value: V, bytes: usize) -> Arc<V> {
        // A second worker may have built the same value outside the write lock.
        let hash = self.hash_key(&key);
        if let Some(slot_idx) = self.find_slot(&key, hash) {
            let entry = self.slots[slot_idx].as_ref().expect("located cache slot");
            entry.touch();
            self.hits[hit_shard()].0.fetch_add(1, Ordering::Relaxed);
            return entry.value.clone();
        }
        let value = Arc::new(value);
        if bytes > self.limit || self.capacity == 0 {
            return value;
        }
        while self.bytes > self.limit - bytes || self.len >= self.capacity {
            let Some(old_idx) = self.order.pop_front() else {
                break;
            };
            let entry = self.slots[old_idx as usize]
                .as_ref()
                .expect("cache order contains a resident slot");
            let credit = entry.frequency.load(Ordering::Relaxed);
            if credit != 0 {
                entry.frequency.store(credit - 1, Ordering::Relaxed);
                self.order.push_back(old_idx);
            } else {
                let old_hash = entry.hash;
                let old_bytes = entry.bytes;
                self.table_remove(old_idx, old_hash);
                self.slots[old_idx as usize] = None;
                self.free.push(old_idx);
                self.len -= 1;
                self.bytes -= old_bytes;
            }
        }
        self.ensure_table_capacity(self.len + 1);
        let entry = Entry {
            key,
            hash,
            value: value.clone(),
            frequency: AtomicU8::new(0),
            bytes,
        };
        let slot_idx = if let Some(reused) = self.free.pop() {
            self.slots[reused as usize] = Some(entry);
            reused
        } else {
            let next = u32::try_from(self.slots.len()).expect("bounded cache slot index");
            self.slots.push(Some(entry));
            next
        };
        self.table_insert(slot_idx, hash);
        self.order.push_back(slot_idx);
        self.len += 1;
        self.bytes += bytes;
        value
    }

    pub fn stats(&self) -> serde_json::Value {
        serde_json::json!({
            "hits": self.hits.iter().map(|hit| hit.0.load(Ordering::Relaxed)).sum::<u64>(),
            "entries": self.len,
            "bytes": self.bytes,
            "limit": self.limit
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::hash::Hasher;

    #[test]
    fn second_chance_evicts_unreferenced_and_caps_bytes() {
        let mut cache = ReadCache::new(4, 4);
        let first = cache.insert(0, vec![0], 1);
        for i in 1..4 {
            cache.insert(i, vec![i], 1);
        }
        assert!(Arc::ptr_eq(&cache.get(&0).unwrap(), &first));
        cache.insert(4, vec![4], 1);
        assert!(cache.get(&0).is_some());
        assert!(cache.get(&1).is_none());
        let oversized = cache.insert(9, vec![9], 5);
        assert_eq!(*oversized, vec![9]);
        assert!(cache.get(&9).is_none());
    }

    #[test]
    fn supports_borrowed_lookups_and_non_clone_keys_without_duplicating_keys() {
        #[derive(PartialEq, Eq, Hash)]
        struct NonCloneKey(Vec<u8>);
        impl Borrow<[u8]> for NonCloneKey {
            fn borrow(&self) -> &[u8] {
                &self.0
            }
        }

        let mut cache: ReadCache<NonCloneKey, usize> = ReadCache::new(64, 4);
        for i in 0..4usize {
            let v = cache.insert(NonCloneKey(vec![i as u8; 8]), i, 8);
            assert_eq!(*v, i);
        }
        // Borrowed &[u8] hit without constructing NonCloneKey.
        assert_eq!(*cache.get(&[0u8; 8][..]).unwrap(), 0);
        // Trigger second-chance eviction: key 0 gets a second chance, key 1 is evicted.
        cache.insert(NonCloneKey(vec![4u8; 8]), 4, 8);
        assert!(cache.get(&[0u8; 8][..]).is_some());
        assert!(cache.get(&[1u8; 8][..]).is_none());
        assert_eq!(*cache.get(&[4u8; 8][..]).unwrap(), 4);
    }

    #[test]
    fn algorithm_r_backward_shift_preserves_all_colliding_entries_under_churn() {
        // Deliberately collide every key to the exact same hash bucket so
        // Algorithm R backward-shift deletion exercises long wrap-around chains.
        #[derive(PartialEq, Eq)]
        struct Colliding(u32);
        impl Hash for Colliding {
            fn hash<H: Hasher>(&self, state: &mut H) {
                0xdead_beef_u64.hash(state);
            }
        }

        let mut cache: ReadCache<Colliding, u32> = ReadCache::new(1024, 16);
        let mut expected_order: VecDeque<(u32, u8)> = VecDeque::new();
        for step in 0u32..512 {
            // Touch an existing item periodically to exercise second-chance rotation.
            if let Some(&(front_id, _)) = expected_order.front()
                && step % 3 == 0
            {
                assert_eq!(*cache.get(&Colliding(front_id)).unwrap(), front_id);
                expected_order[0].1 = (expected_order[0].1 + 1).min(MAX_FREQ);
            }
            cache.insert(Colliding(step), step, 1);
            while expected_order.len() >= 16 {
                let (old, recent) = expected_order.pop_front().unwrap();
                if recent > 0 {
                    expected_order.push_back((old, recent - 1));
                } else {
                    break;
                }
            }
            expected_order.push_back((step, 0));
            assert_eq!(cache.len, expected_order.len());
            for &(id, _) in &expected_order {
                // Verify resident entries are still reachable via lookup without mutating the frequency.
                let hash = cache.hash_key(&Colliding(id));
                let slot = cache
                    .find_slot(&Colliding(id), hash)
                    .expect("resident colliding key must remain findable");
                assert_eq!(*cache.slots[slot].as_ref().unwrap().value, id);
            }
        }
    }

    #[test]
    fn saturated_hot_entries_survive_multi_pass_scan_bursts() {
        let mut cache = ReadCache::new(4, 4);
        let hot = cache.insert(0, vec![0], 1);
        for i in 1..4 {
            cache.insert(i, vec![i], 1);
        }
        // Saturate entry 0 to MAX_FREQ (= 3).
        for _ in 0..8 {
            assert!(Arc::ptr_eq(&cache.get(&0).unwrap(), &hot));
        }
        // A scan burst of 6 one-hit items must not evict the hot entry.
        for i in 10..16 {
            cache.insert(i, vec![i], 1);
        }
        assert!(cache.get(&0).is_some());
    }
}
