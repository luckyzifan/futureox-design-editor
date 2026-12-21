#![cfg(not(target_arch = "wasm32"))]

use futureox_design_kernel::worker_pool::WorkerPool;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

#[test]
fn persistent_worker_pool_executes_all_indices_exactly_once_and_handles_nested_saturation() {
    let pool = Arc::new(WorkerPool::new(4));
    assert_eq!(pool.worker_count(), 4);
    assert_eq!(pool.concurrency(), 5);

    let total = 257;
    let slots = Arc::new(Mutex::new(vec![0usize; total]));
    let cancel = Arc::new(AtomicBool::new(false));
    let slots_ref = Arc::clone(&slots);
    let inner_pool = Arc::clone(&pool);

    // Exercise nested batch calls under full worker saturation: must never deadlock.
    pool.execute_indexed(total, cancel, move |index, _| {
        if index % 32 == 0 {
            let nested_sum = Arc::new(AtomicUsize::new(0));
            let nested_ref = Arc::clone(&nested_sum);
            inner_pool
                .execute_indexed(16, Arc::new(AtomicBool::new(false)), move |sub, _| {
                    nested_ref.fetch_add(sub + 1, Ordering::Relaxed);
                })
                .unwrap();
            assert_eq!(nested_sum.load(Ordering::Relaxed), 136);
        }
        slots_ref.lock().unwrap()[index] += index + 1;
    })
    .unwrap();

    let final_slots = slots.lock().unwrap();
    for (idx, &val) in final_slots.iter().enumerate() {
        assert_eq!(val, idx + 1, "index {idx} was not evaluated once");
    }
}

#[test]
fn persistent_worker_pool_propagates_cancellation_immediately() {
    let pool = WorkerPool::new(4);
    let cancel = Arc::new(AtomicBool::new(false));
    let executed = Arc::new(AtomicUsize::new(0));
    let executed_ref = Arc::clone(&executed);

    pool.execute_indexed(10_000, Arc::clone(&cancel), move |index, flag| {
        executed_ref.fetch_add(1, Ordering::Relaxed);
        if index == 12 {
            flag.store(true, Ordering::Release);
        }
    })
    .unwrap();

    assert!(cancel.load(Ordering::Acquire));
    assert!(
        executed.load(Ordering::Relaxed) < 10_000,
        "cancellation must short-circuit remaining batch work"
    );
}
