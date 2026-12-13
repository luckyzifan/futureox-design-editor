//! Bounded second-chance cache re-exported from `futureox-design-model`.
pub(crate) use futureox_design_model::read_cache::ReadCache;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, RwLock};
    #[test]
    fn shared_hits_preserve_values_and_bounded_eviction() {
        let mut cache = ReadCache::new(4, 4);
        let first = cache.insert(0, vec![0], 1);
        for i in 1..4 {
            cache.insert(i, vec![i], 1);
        }
        let cache = Arc::new(RwLock::new(cache));
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let cache_ref = Arc::clone(&cache);
        let first_ref = Arc::clone(&first);
        crate::worker_pool::global()
            .execute_indexed(8, cancel, move |_, _| {
                for _ in 0..1000 {
                    assert!(Arc::ptr_eq(
                        &cache_ref.read().unwrap().get(&0).unwrap(),
                        &first_ref
                    ));
                }
            })
            .unwrap();
        let mut cache = cache.write().unwrap();
        assert_eq!(cache.stats()["hits"], 8000);
        cache.insert(4, vec![4], 1);
        assert!(cache.get(&0).is_some());
        assert!(cache.get(&1).is_none());
        assert!(Arc::ptr_eq(&cache.insert(0, vec![99], 1), &first));
        let oversized = cache.insert(9, vec![9], 5);
        assert_eq!(*oversized, vec![9]);
        assert!(cache.get(&9).is_none());
        cache.insert(5, vec![5], 4);
        assert_eq!(cache.stats()["entries"], 1);
        assert_eq!(cache.stats()["bytes"], 4);
        assert_eq!(
            *first,
            vec![0],
            "eviction cannot invalidate a borrowed outline"
        );
    }
}
