//! Persistent, bounded worker pool for CPU-side kernel batch fan-out.
//!
//! Replaces per-frame `std::thread::scope` OS thread creation/join overhead on
//! hot paths (`AreaProgram::compile_crop`, `parallel_root_map`, etc.) while
//! preserving `#![forbid(unsafe_code)]`, deterministic output ordering, and
//! `SharedCancelGuard` cancellation propagation.
//!
//! Threading model: this pool serves `'static` indexed batch jobs (caller
//! participates, helpers park between batches). Borrowed mutable scanline
//! bands cannot be `'static`, so `futureox-design-color::scanline_parallel`
//! runs them on a dedicated scoped Rayon pool. The final band stays on the
//! calling thread to retain its cancellation probe. Each pool caps its helper
//! threads and parks them between batches.

use std::{
    collections::VecDeque,
    sync::{
        Arc, Condvar, LazyLock, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    thread::JoinHandle,
    time::Duration,
};

/// Helpers beyond the calling thread. Windows editors commonly run on 16-24
/// logical cores; the caller plus 15 helpers stays at the 16-thread ceiling the
/// scanline pool already uses. Other platforms keep the measured seven.
#[cfg(windows)]
const MAX_POOL_WORKERS: usize = 15;
#[cfg(not(windows))]
const MAX_POOL_WORKERS: usize = 7;

/// Isolate hot atomic counters on their own cache line (128 bytes covers both
/// 64-byte x86-64 lines and 128-byte Apple Silicon / ARM64 spatial-prefetch
/// pairs) so cross-core index claiming does not false-share with completion
/// tracking.
#[repr(align(128))]
struct CachePadded<T>(T);

type DynWork = dyn Fn(usize, &Arc<AtomicBool>) + Send + Sync + 'static;

struct BatchJob<F: ?Sized = DynWork> {
    id: u64,
    total: usize,
    next: CachePadded<AtomicUsize>,
    active_helpers: CachePadded<AtomicUsize>,
    queued: AtomicBool,
    cancel: Arc<AtomicBool>,
    panicked: AtomicBool,
    done_state: (Mutex<()>, Condvar),
    work: F,
}

struct QueueState {
    shutdown: bool,
    batches: VecDeque<(Arc<BatchJob>, usize)>,
}

pub struct WorkerPool {
    worker_count: usize,
    next_id: AtomicU64,
    queue: Arc<(Mutex<QueueState>, Condvar)>,
    handles: Vec<JoinHandle<()>>,
}

static GLOBAL_POOL: LazyLock<WorkerPool> = LazyLock::new(WorkerPool::from_available_parallelism);

pub fn global() -> &'static WorkerPool {
    &GLOBAL_POOL
}

enum ScopedSpawnerKind<'scope, 'env> {
    Rayon(&'env rayon::Scope<'scope>),
    Inline(core::marker::PhantomData<(&'scope (), &'env ())>),
}

/// Persistent bounded scoped thread pool for non-`'static` borrowed batch tasks
/// (`TiledRenderer` tile batches, `canvas_snapshot` window conversions, etc.),
/// eliminating per-frame `std::thread::scope` OS thread creation/teardown churn.
pub struct ScopedSpawner<'scope, 'env>(ScopedSpawnerKind<'scope, 'env>);

impl<'scope> ScopedSpawner<'scope, '_> {
    #[inline]
    pub fn spawn<F>(&self, task: F)
    where
        F: FnOnce() + Send + 'scope,
    {
        match self.0 {
            ScopedSpawnerKind::Rayon(scope) => scope.spawn(move |_| task()),
            ScopedSpawnerKind::Inline(_) => task(),
        }
    }
}

fn scoped_rayon_pool() -> Option<&'static rayon::ThreadPool> {
    static SCOPED_POOL: std::sync::OnceLock<Option<rayon::ThreadPool>> = std::sync::OnceLock::new();
    SCOPED_POOL
        .get_or_init(|| {
            let max_threads = if cfg!(windows) { 16 } else { 8 };
            let threads = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1)
                .clamp(1, max_threads);
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .thread_name(|idx| format!("futureox-scoped-{idx}"))
                .build()
                .ok()
        })
        .as_ref()
}

/// Run a non-`'static` scoped fan-out on the persistent bounded Rayon pool
/// (degrading cleanly to inline execution if OS thread creation is unavailable).
pub fn in_place_scope<'scope, F, R>(body: F) -> R
where
    F: FnOnce(&ScopedSpawner<'scope, '_>) -> R,
{
    if let Some(pool) = scoped_rayon_pool() {
        return pool.in_place_scope(|scope| {
            let spawner = ScopedSpawner(ScopedSpawnerKind::Rayon(scope));
            body(&spawner)
        });
    }
    let inline = ScopedSpawner(ScopedSpawnerKind::Inline(core::marker::PhantomData));
    body(&inline)
}

impl WorkerPool {
    pub fn from_available_parallelism() -> Self {
        let total = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        // Caller participates directly in draining each batch, so N-1 parked
        // helpers yield up to 8 concurrent threads without oversubscribing.
        let helpers = total.saturating_sub(1).min(MAX_POOL_WORKERS);
        Self::new(helpers)
    }

    pub fn new(worker_count: usize) -> Self {
        let worker_count = worker_count.min(MAX_POOL_WORKERS);
        let queue = Arc::new((
            Mutex::new(QueueState {
                shutdown: false,
                batches: VecDeque::new(),
            }),
            Condvar::new(),
        ));
        let mut handles = Vec::with_capacity(worker_count);
        for idx in 0..worker_count {
            let shared = Arc::clone(&queue);
            if let Ok(handle) = std::thread::Builder::new()
                .name(format!("futureox-worker-{idx}"))
                .spawn(move || worker_loop(shared))
            {
                handles.push(handle);
            }
        }
        Self {
            worker_count: handles.len(),
            next_id: AtomicU64::new(1),
            queue,
            handles,
        }
    }

    pub fn worker_count(&self) -> usize {
        self.worker_count
    }

    /// Total concurrent participants including the calling thread (`1..=8`).
    pub fn concurrency(&self) -> usize {
        self.worker_count + 1
    }

    /// Execute `0..total` indexed work units across the caller and up to
    /// `self.worker_count` persistent helper threads.
    ///
    /// Safe against saturation and nested calls: the calling thread always
    /// drains items itself and only waits for helpers that actually claimed
    /// this batch.
    pub fn execute_indexed<F>(
        &self,
        total: usize,
        cancel: Arc<AtomicBool>,
        work: F,
    ) -> Result<(), String>
    where
        F: Fn(usize, &Arc<AtomicBool>) + Send + Sync + 'static,
    {
        self.execute_indexed_with_helpers(total, self.worker_count, cancel, work)
    }

    /// Execute `0..total` with at most `helper_cap` helpers from this pool.
    /// The calling thread still participates; callers admitted by a smaller
    /// host compute budget run with fewer helpers instead of oversubscribing.
    pub fn execute_indexed_with_helpers<F>(
        &self,
        total: usize,
        helper_cap: usize,
        cancel: Arc<AtomicBool>,
        work: F,
    ) -> Result<(), String>
    where
        F: Fn(usize, &Arc<AtomicBool>) + Send + Sync + 'static,
    {
        if total == 0 {
            return Ok(());
        }
        let max_helpers = self
            .worker_count
            .min(helper_cap)
            .min(total.saturating_sub(1));
        if max_helpers == 0 || total == 1 {
            for index in 0..total {
                if crate::render_cancellation::checkpoint().is_err() {
                    cancel.store(true, Ordering::Release);
                    return Err(crate::error_codes::PREVIEW_CANCELLED.into());
                }
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                work(index, &cancel);
            }
            return Ok(());
        }

        let batch_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        // Single allocation: unsized coercion stores `work` inline inside the Arc.
        let batch: Arc<BatchJob> = Arc::new(BatchJob {
            id: batch_id,
            total,
            next: CachePadded(AtomicUsize::new(0)),
            active_helpers: CachePadded(AtomicUsize::new(0)),
            queued: AtomicBool::new(true),
            cancel: Arc::clone(&cancel),
            panicked: AtomicBool::new(false),
            done_state: (Mutex::new(()), Condvar::new()),
            work,
        });

        struct CallerUnwindGuard<'a> {
            cancel: &'a AtomicBool,
            completed: bool,
        }
        impl Drop for CallerUnwindGuard<'_> {
            fn drop(&mut self) {
                if !self.completed {
                    self.cancel.store(true, Ordering::Release);
                }
            }
        }
        let mut unwind_guard = CallerUnwindGuard {
            cancel: &cancel,
            completed: false,
        };

        {
            let (lock, cvar) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.batches.push_back((Arc::clone(&batch), max_helpers));
            drop(state);
            if max_helpers >= self.worker_count {
                cvar.notify_all();
            } else {
                for _ in 0..max_helpers {
                    cvar.notify_one();
                }
            }
        }

        // Caller participates directly in draining the lock-free index queue.
        loop {
            if crate::render_cancellation::checkpoint().is_err() {
                cancel.store(true, Ordering::Release);
                break;
            }
            if cancel.load(Ordering::Acquire) {
                break;
            }
            let index = batch.next.0.fetch_add(1, Ordering::Relaxed);
            if index >= total {
                break;
            }
            (batch.work)(index, &cancel);
        }

        // Close admission for this batch so late-waking workers do not claim an
        // already-drained job. Fast path skips `queue.lock()` whenever the last
        // helper already popped this batch (Acquire pairs with the Release store
        // made after the helper's `active_helpers.fetch_add`).
        if batch.queued.load(Ordering::Acquire) {
            let (lock, _) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            if batch.queued.load(Ordering::Relaxed) {
                state.batches.retain(|(item, _)| item.id != batch_id);
                batch.queued.store(false, Ordering::Release);
            }
        }

        // Wait only for helpers that actually claimed this batch. Fast path
        // avoids touching `done_lock` when all helpers have already finished.
        if batch.active_helpers.0.load(Ordering::Acquire) != 0 {
            let (done_lock, done_cvar) = &batch.done_state;
            let cancellable = crate::render_cancellation::is_cancellable();
            loop {
                if cancellable && crate::render_cancellation::checkpoint().is_err() {
                    cancel.store(true, Ordering::Release);
                }
                if batch.active_helpers.0.load(Ordering::Acquire) == 0 {
                    break;
                }
                let guard = done_lock.lock().unwrap_or_else(|e| e.into_inner());
                if batch.active_helpers.0.load(Ordering::Acquire) == 0 {
                    break;
                }
                if cancellable {
                    let (guard, _) = done_cvar
                        .wait_timeout(guard, Duration::from_millis(2))
                        .unwrap_or_else(|e| e.into_inner());
                    drop(guard);
                } else {
                    let guard = done_cvar
                        .wait(guard)
                        .unwrap_or_else(|e| e.into_inner());
                    drop(guard);
                }
            }
        }

        unwind_guard.completed = true;
        if batch.panicked.load(Ordering::Acquire) {
            return Err("Kernel worker thread panicked".into());
        }
        crate::render_cancellation::checkpoint()?;
        Ok(())
    }
}

impl Drop for WorkerPool {
    fn drop(&mut self) {
        {
            let (lock, cvar) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.shutdown = true;
            state.batches.clear();
            drop(state);
            cvar.notify_all();
        }
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
    }
}

struct ActiveHelperGuard<'a> {
    batch: &'a BatchJob,
    completed_cleanly: bool,
}

impl Drop for ActiveHelperGuard<'_> {
    fn drop(&mut self) {
        if !self.completed_cleanly {
            self.batch.panicked.store(true, Ordering::Release);
            self.batch.cancel.store(true, Ordering::Release);
        }
        // Only the final `1 -> 0` helper acquires `done_lock` to wake a parked
        // caller, eliminating `done_lock` contention on all intermediate exits.
        if self.batch.active_helpers.0.fetch_sub(1, Ordering::AcqRel) == 1 {
            let (lock, cvar) = &self.batch.done_state;
            let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            cvar.notify_all();
        }
    }
}

fn worker_loop(shared: Arc<(Mutex<QueueState>, Condvar)>) {
    let (lock, cvar) = &*shared;
    loop {
        let batch = {
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if state.shutdown {
                    return;
                }
                if let Some(front) = state.batches.front_mut() {
                    let job = Arc::clone(&front.0);
                    let can_claim = !job.cancel.load(Ordering::Acquire)
                        && job.next.0.load(Ordering::Relaxed) < job.total;
                    let pop = front.1 <= 1 || !can_claim;
                    if can_claim {
                        job.active_helpers.0.fetch_add(1, Ordering::AcqRel);
                    }
                    if pop {
                        state.batches.pop_front();
                        job.queued.store(false, Ordering::Release);
                    } else {
                        front.1 -= 1;
                    }
                    if can_claim {
                        break job;
                    }
                    continue;
                }
                state = cvar.wait(state).unwrap_or_else(|e| e.into_inner());
            }
        };

        let mut helper_guard = ActiveHelperGuard {
            batch: &batch,
            completed_cleanly: false,
        };
        let cancel_guard =
            crate::render_cancellation::SharedCancelGuard::bind(Arc::clone(&batch.cancel));
        // Contain panics per batch so persistent helper threads survive and
        // continue serving subsequent batches while the caller still receives
        // the explicit panic error.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            loop {
                if batch.cancel.load(Ordering::Acquire) {
                    break;
                }
                let index = batch.next.0.fetch_add(1, Ordering::Relaxed);
                if index >= batch.total {
                    break;
                }
                (batch.work)(index, &batch.cancel);
            }
        }));
        if outcome.is_ok() {
            helper_guard.completed_cleanly = true;
        }
        drop(cancel_guard);
        drop(helper_guard);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_place_scope_executes_borrowed_stack_tasks_on_persistent_pool() {
        let counter = AtomicUsize::new(0);
        let slots = Mutex::new(vec![0usize; 32]);
        in_place_scope(|scope| {
            for idx in 0..32usize {
                let counter = &counter;
                let slots = &slots;
                scope.spawn(move || {
                    counter.fetch_add(1, Ordering::Relaxed);
                    slots.lock().unwrap_or_else(|e| e.into_inner())[idx] = idx + 1;
                });
            }
        });
        assert_eq!(counter.load(Ordering::Relaxed), 32);
        let values = slots.into_inner().unwrap_or_else(|e| e.into_inner());
        assert_eq!(values, (1..=32).collect::<Vec<_>>());
    }

    #[test]
    fn worker_pool_survives_helper_panic_and_continues_serving_batches() {
        let pool = WorkerPool::new(2);
        let err = pool
            .execute_indexed(32, Arc::new(AtomicBool::new(false)), |idx, _| {
                // Spin briefly on index 0 so a helper claims another index and panics.
                if idx == 0 {
                    std::thread::sleep(Duration::from_millis(5));
                } else {
                    panic!("injected helper panic on index {idx}");
                }
            })
            .unwrap_err();
        assert!(err.contains("panicked"), "unexpected error: {err}");

        // Both persistent workers must still be alive and execute subsequent batches.
        let sum = Arc::new(AtomicUsize::new(0));
        let sum_ref = Arc::clone(&sum);
        pool.execute_indexed(64, Arc::new(AtomicBool::new(false)), move |idx, _| {
            sum_ref.fetch_add(idx + 1, Ordering::Relaxed);
        })
        .unwrap();
        assert_eq!(sum.load(Ordering::Relaxed), 64 * 65 / 2);
    }

    #[test]
    fn worker_pool_concurrent_callers_and_mixed_batch_sizes_have_no_lost_wakeups() {
        let pool = Arc::new(WorkerPool::new(4));
        let sizes = [1usize, 2, 3, 4, 7, 16, 33, 64];
        std::thread::scope(|scope| {
            for thread_idx in 0..4usize {
                let pool = Arc::clone(&pool);
                scope.spawn(move || {
                    for iter in 0..80usize {
                        let total = sizes[(thread_idx + iter) % sizes.len()];
                        let sum = Arc::new(AtomicUsize::new(0));
                        let sum_ref = Arc::clone(&sum);
                        pool.execute_indexed(total, Arc::new(AtomicBool::new(false)), move |i, _| {
                            sum_ref.fetch_add(i + 1, Ordering::Relaxed);
                        })
                        .unwrap();
                        assert_eq!(sum.load(Ordering::Relaxed), total * (total + 1) / 2);
                    }
                });
            }
        });
    }

    #[test]
    fn worker_pool_caller_unwind_cancels_active_helpers() {
        let pool = Arc::new(WorkerPool::new(2));
        let cancel = Arc::new(AtomicBool::new(false));
        let pool_ref = Arc::clone(&pool);
        let cancel_ref = Arc::clone(&cancel);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _ = pool_ref.execute_indexed(64, cancel_ref, |idx, _| {
                if idx == 0 {
                    panic!("caller unwind");
                }
                std::thread::sleep(Duration::from_millis(2));
            });
        }));
        assert!(result.is_err());
        assert!(
            cancel.load(Ordering::Acquire),
            "caller unwind must signal cancellation to active helpers"
        );
    }
}
