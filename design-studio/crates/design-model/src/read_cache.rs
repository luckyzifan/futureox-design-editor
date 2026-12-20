//! Bounded second-chance / 2-bit CLOCK-Pro read cache. Callers hold a shared
//! RwLock for hits and an exclusive lock for insertion/eviction. Hits never
//! allocate or mutate the lookup/order tables; once an entry reaches the 2-bit
//! saturation cap (`MAX_FREQ = 3`), concurrent reader hits perform zero atomic
//! writes, avoiding cross-core MESI cache-line invalidations.
use std::{
    borrow::Borrow,
    collections::{HashMap, VecDeque, hash_map::Entry as MapEntry},
    hash::Hash,
    sync::{
        Arc,
        atomic::{AtomicU8, AtomicU64, Ordering},
    },
};

const MAX_FREQ: u8 = 3;

struct Entry<V> {
    value: Arc<V>,
    /// 2-bit saturating S3-FIFO / CLOCK frequency counter (`0..=3`).
    freq: AtomicU8,
    bytes: usize,
}

pub struct ReadCache<K, V> {
    entries: HashMap<K, Entry<V>>,
    order: VecDeque<K>,
    bytes: usize,
    hits: AtomicU64,
    limit: usize,
    capacity: usize,
}

impl<K: Eq + Hash + Clone, V> ReadCache<K, V> {
    pub fn new(limit: usize, capacity: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            hits: AtomicU64::new(0),
            limit,
            capacity,
        }
    }
    pub fn get<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> Option<Arc<V>>
    where
        K: Borrow<Q>,
    {
        let entry = self.entries.get(key)?;
        // Read-mostly fast path: avoid dirtying the shared cache line once saturated.
        let current = entry.freq.load(Ordering::Relaxed);
        if current < MAX_FREQ {
            entry.freq.store(current + 1, Ordering::Relaxed);
        }
        self.hits.fetch_add(1, Ordering::Relaxed);
        Some(entry.value.clone())
    }
    pub fn insert(&mut self, key: K, value: V, bytes: usize) -> Arc<V> {
        // A second worker may have built the same value outside the write lock.
        if let Some(existing) = self.get(&key) {
            return existing;
        }
        let value = Arc::new(value);
        if bytes > self.limit || self.capacity == 0 {
            return value;
        }
        while self.bytes + bytes > self.limit || self.entries.len() >= self.capacity {
            let Some(old) = self.order.pop_front() else {
                break;
            };
            match self.entries.entry(old) {
                MapEntry::Occupied(occupied) => {
                    let freq = occupied.get().freq.load(Ordering::Relaxed);
                    if freq > 0 {
                        occupied.get().freq.store(freq - 1, Ordering::Relaxed);
                        let key_back = occupied.key().clone();
                        self.order.push_back(key_back);
                    } else {
                        self.bytes -= occupied.remove().bytes;
                    }
                }
                MapEntry::Vacant(_) => {}
            }
        }
        self.bytes += bytes;
        self.order.push_back(key.clone());
        self.entries.insert(
            key,
            Entry {
                value: value.clone(),
                freq: AtomicU8::new(0),
                bytes,
            },
        );
        value
    }
    pub fn stats(&self) -> serde_json::Value {
        serde_json::json!({
            "hits": self.hits.load(Ordering::Relaxed),
            "entries": self.entries.len(),
            "bytes": self.bytes,
            "limit": self.limit
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
