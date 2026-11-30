#![cfg(not(target_arch = "wasm32"))]

use futureox_design_kernel::worker_pool::WorkerPool;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Instant,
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

#[test]
fn persistent_worker_pool_beats_cold_thread_scope_dispatch_latency() {
    let pool = WorkerPool::new(6);
    // Warm up
    for _ in 0..10 {
        let sum = Arc::new(AtomicUsize::new(0));
        let s = Arc::clone(&sum);
        pool.execute_indexed(64, Arc::new(AtomicBool::new(false)), move |i, _| {
            s.fetch_add(i.wrapping_mul(2654435761), Ordering::Relaxed);
        })
        .unwrap();
    }

    let iterations = 200;
    let t_pool = Instant::now();
    for _ in 0..iterations {
        let sum = Arc::new(AtomicUsize::new(0));
        let s = Arc::clone(&sum);
        pool.execute_indexed(64, Arc::new(AtomicBool::new(false)), move |i, _| {
            s.fetch_add(i.wrapping_mul(2654435761), Ordering::Relaxed);
        })
        .unwrap();
        std::hint::black_box(sum.load(Ordering::Relaxed));
    }
    let pool_us = t_pool.elapsed().as_micros();

    let t_scope = Instant::now();
    for _ in 0..iterations {
        let next = AtomicUsize::new(0);
        let sum = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..6 {
                let next = &next;
                let sum = &sum;
                scope.spawn(move || {
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= 64 {
                            break;
                        }
                        sum.fetch_add(i.wrapping_mul(2654435761), Ordering::Relaxed);
                    }
                });
            }
        });
        std::hint::black_box(sum.load(Ordering::Relaxed));
    }
    let scope_us = t_scope.elapsed().as_micros();

    eprintln!(
        "BENCH worker_pool={}us ({:.1}us/batch) vs thread::scope={}us ({:.1}us/batch) -> {:.2}x speedup",
        pool_us,
        pool_us as f64 / iterations as f64,
        scope_us,
        scope_us as f64 / iterations as f64,
        scope_us as f64 / (pool_us.max(1) as f64)
    );
    assert!(
        pool_us < scope_us,
        "warm WorkerPool ({pool_us}us) must beat OS thread::scope spawn/join ({scope_us}us)"
    );
}
