use super::*;
use std::collections::HashSet;

fn shape(slot: usize) -> ProgramShape {
    (slot, 0, 0, 1, 1, (0, 0, 0, 0), false, true)
}
fn program(value: f32, words: usize) -> Arc<CachedProgram> {
    Arc::new(CachedProgram::new(
        crate::area_program::AreaProgram {
            rect: Rect::new(0, 0, 1, 1),
            data: vec![value; words],
        },
        None,
    ))
}
fn dirty(id: &str) -> HashSet<String> {
    [id.to_owned()].into_iter().collect()
}

#[test]
fn previous_pose_programs_cannot_be_reused_as_current_crop_hits() {
    let mut cache = ProgramCache::default();
    let previous = program(1., 4);
    cache.insert("moving", shape(0), previous.clone());
    cache.insert("moving", shape(1), previous.clone());
    cache.mark_shift_sources(&dirty("moving"));
    assert!(!cache.contains("moving", &shape(0)));
    assert!(cache.get("moving", &shape(0)).is_none());
    assert!(Arc::ptr_eq(
        &cache.get_shift_source("moving", &shape(0)).unwrap(),
        &previous
    ));

    let current = program(2., 8);
    cache.insert("moving", shape(0), current.clone());
    cache.discard_shift_sources();
    assert!(!cache.contains("moving", &shape(1)));
    assert!(Arc::ptr_eq(
        &cache.get("moving", &shape(0)).unwrap(),
        &current
    ));
    assert_eq!(cache.bytes, ProgramCache::program_bytes("moving", &current));
}

#[test]
fn replacement_accounts_only_one_live_program_and_fifo_record() {
    let mut cache = ProgramCache::default();
    cache.insert("moving", shape(0), program(1., 4));
    let replacement = program(2., 8);
    cache.insert("moving", shape(0), replacement.clone());
    assert_eq!(cache.bytes, 8 * 4 + "moving".len() * 2 + 512);
    assert_eq!(cache.len(), 1);
    assert_eq!(cache.order.len(), 1);
    assert!(Arc::ptr_eq(
        &cache.get("moving", &shape(0)).unwrap(),
        &replacement
    ));
}

#[test]
fn invalidation_preserves_other_nodes_and_live_program_readers() {
    let mut cache = ProgramCache::default();
    let reader = program(1., 4);
    let fixed = program(3., 12);
    cache.insert("moving", shape(0), reader.clone());
    cache.insert("moving", shape(1), program(2., 8));
    cache.insert("fixed", shape(0), fixed.clone());
    cache.retain_nodes(&dirty("moving"));
    assert!(!cache.entries.contains_key("moving"));
    assert!(cache.get("moving", &shape(0)).is_none());
    assert!(cache.get("moving", &shape(1)).is_none());
    assert_eq!(reader.data, vec![1.; 4]);
    assert!(Arc::ptr_eq(&cache.get("fixed", &shape(0)).unwrap(), &fixed));
    assert_eq!(cache.bytes, 12 * 4 + "fixed".len() * 2 + 512);
    assert_eq!(cache.order.len(), 1);
    cache.retain_nodes(&dirty("missing"));
    assert_eq!(cache.len(), 1);
    cache.retain_nodes(&dirty("fixed"));
    assert_eq!((cache.len(), cache.bytes, cache.order.len()), (0, 0, 0));
    assert!(cache.entries.is_empty());
}

#[test]
fn repeated_invalidation_and_reinsertion_keeps_fifo_storage_bounded() {
    let mut cache = ProgramCache::default();
    cache.insert("fixed", shape(0), program(3., 12));
    for i in 0..5000 {
        cache.insert("moving", shape(0), program(i as f32, 4));
        cache.retain_nodes(&dirty("moving"));
        assert_eq!(cache.order.len(), 1, "iteration {i}");
        assert_eq!(cache.len(), 1);
    }
    assert_eq!(cache.bytes, 12 * 4 + "fixed".len() * 2 + 512);
}

#[test]
fn reinsertion_is_evicted_in_its_new_fifo_position() {
    let mut cache = ProgramCache::default();
    let words = ProgramCache::LIMIT / 12;
    cache.insert("a", shape(0), program(1., words));
    cache.insert("b", shape(0), program(2., words));
    cache.retain_nodes(&dirty("a"));
    let newer = program(3., words);
    cache.insert("a", shape(0), newer.clone());
    cache.insert("c", shape(0), program(4., words));
    assert!(cache.get("b", &shape(0)).is_none());
    assert!(Arc::ptr_eq(&cache.get("a", &shape(0)).unwrap(), &newer));
    assert!(cache.get("c", &shape(0)).is_some());
    assert_eq!(cache.len(), 2);
    assert_eq!(cache.order.len(), 2);
    assert_eq!(cache.entries.len(), 2);
    assert_eq!(cache.bytes, 2 * (words * 4 + 2 + 512));
    assert!(cache.bytes <= ProgramCache::LIMIT);
}

#[test]
fn oversized_program_does_not_disturb_resident_entries() {
    let mut cache = ProgramCache::default();
    let fixed = program(1., 4);
    cache.insert("fixed", shape(0), fixed.clone());
    let before = cache.bytes;
    cache.insert("large", shape(0), program(2., ProgramCache::LIMIT / 4));
    assert_eq!(cache.bytes, before);
    assert_eq!(cache.order.len(), 1);
    assert!(Arc::ptr_eq(&cache.get("fixed", &shape(0)).unwrap(), &fixed));
    assert!(cache.get("large", &shape(0)).is_none());
}

#[test]
fn fifo_serial_rollover_preserves_entries_order_and_accounting() {
    let mut cache = ProgramCache::default();
    let words = ProgramCache::LIMIT / 12;
    cache.next_order = u64::MAX - 1;
    let first = program(1., words);
    cache.insert("first", shape(0), first.clone());
    assert_eq!(cache.next_order, u64::MAX);
    let second = program(2., words);
    cache.insert("second", shape(0), second.clone());
    assert_eq!(cache.next_order, 2);
    assert_eq!(cache.order.keys().copied().collect::<Vec<_>>(), vec![0, 1]);
    assert!(Arc::ptr_eq(&cache.get("first", &shape(0)).unwrap(), &first));
    assert!(Arc::ptr_eq(
        &cache.get("second", &shape(0)).unwrap(),
        &second
    ));
    cache.insert("third", shape(0), program(3., words));
    assert!(cache.get("first", &shape(0)).is_none());
    assert!(cache.get("second", &shape(0)).is_some());
    assert!(cache.get("third", &shape(0)).is_some());
    assert_eq!(cache.order.len(), 2);
    assert_eq!(cache.len(), 2);
    assert_eq!(
        cache.bytes,
        2 * words * 4 + ("second".len() + "third".len()) * 2 + 1024
    );
    cache.retain_nodes(&dirty("second"));
    assert_eq!(cache.order.len(), 1);
    assert_eq!(cache.bytes, words * 4 + "third".len() * 2 + 512);
}

#[test]
#[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
fn benchmark_single_node_cache_invalidation() {
    use std::{hint::black_box, time::Instant};
    for count in [3000, 10000] {
        let mut cache = ProgramCache::default();
        let shared = program(1., 8);
        for i in 0..count {
            cache.insert(&format!("node-{i:05}"), shape(0), shared.clone());
        }
        let dirty = dirty("node-00000");
        let mut samples = Vec::new();
        for sample in 0..36 {
            let start = Instant::now();
            for _ in 0..32 {
                cache.retain_nodes(black_box(&dirty));
                cache.insert("node-00000", shape(0), shared.clone());
            }
            if sample >= 5 {
                samples.push(start.elapsed().as_secs_f64() * 1000. / 32.);
            }
        }
        samples.sort_by(f64::total_cmp);
        println!(
            "{}",
            serde_json::json!({"nodes":count,"p50Ms":samples[15],"p95Ms":samples[29],"samplesMs":samples})
        );
        assert_eq!(cache.len(), count);
        assert_eq!(cache.order.len(), count);
    }
}
