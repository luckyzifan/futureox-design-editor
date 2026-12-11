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
//! runs them with `rayon::scope` on a persistent global pool capped at the
//! measured scanline worker count, instead of spawning OS threads per call.
//! Both pools park when idle and stay within their measured caps, so
//! concurrent use stays within the sum of the two bounds rather than growing
//! with frame count.

use std::{
    collections::VecDeque,
    sync::{
        Arc, Condvar, LazyLock, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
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

struct BatchJob {
    id: u64,
    total: usize,
    next: AtomicUsize,
    cancel: Arc<AtomicBool>,
    panicked: AtomicBool,
    done_state: (Mutex<usize>, Condvar),
    work: Box<dyn Fn(usize, &Arc<AtomicBool>) + Send + Sync + 'static>,
}

struct QueueState {
    shutdown: bool,
    next_id: u64,
    batches: VecDeque<(Arc<BatchJob>, usize)>,
}

pub struct WorkerPool {
    worker_count: usize,
    queue: Arc<(Mutex<QueueState>, Condvar)>,
    handles: Vec<JoinHandle<()>>,
}

static GLOBAL_POOL: LazyLock<WorkerPool> = LazyLock::new(WorkerPool::from_available_parallelism);

pub fn global() -> &'static WorkerPool {
    &GLOBAL_POOL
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
                next_id: 1,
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
        if total == 0 {
            return Ok(());
        }
        if self.worker_count == 0 || total == 1 {
            for index in 0..total {
                if crate::render_cancellation::checkpoint().is_err() {
                    cancel.store(true, Ordering::Release);
                    return Err("PREVIEW_CANCELLED".into());
                }
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                work(index, &cancel);
            }
            return Ok(());
        }

        let max_helpers = self.worker_count.min(total - 1);
        let batch_id = {
            let (lock, _) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            let id = state.next_id;
            state.next_id = state.next_id.wrapping_add(1);
            id
        };
        let batch = Arc::new(BatchJob {
            id: batch_id,
            total,
            next: AtomicUsize::new(0),
            cancel: Arc::clone(&cancel),
            panicked: AtomicBool::new(false),
            done_state: (Mutex::new(0), Condvar::new()),
            work: Box::new(work),
        });

        {
            let (lock, cvar) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.batches.push_back((Arc::clone(&batch), max_helpers));
            if max_helpers == 1 {
                cvar.notify_one();
            } else {
                cvar.notify_all();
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
            let index = batch.next.fetch_add(1, Ordering::Relaxed);
            if index >= total {
                break;
            }
            (batch.work)(index, &cancel);
        }

        // Close admission for this batch so late-waking workers do not claim an
        // already-drained job.
        {
            let (lock, _) = &*self.queue;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.batches.retain(|(item, _)| item.id != batch_id);
        }

        // Wait only for helpers that actually claimed this batch.
        let (done_lock, done_cvar) = &batch.done_state;
        loop {
            if crate::render_cancellation::checkpoint().is_err() {
                cancel.store(true, Ordering::Release);
            }
            let guard = done_lock.lock().unwrap_or_else(|e| e.into_inner());
            if *guard == 0 {
                break;
            }
            let (guard, _) = done_cvar
                .wait_timeout(guard, Duration::from_millis(2))
                .unwrap_or_else(|e| e.into_inner());
            drop(guard);
        }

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
        let (lock, cvar) = &self.batch.done_state;
        let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
        *active = active.saturating_sub(1);
        if *active == 0 {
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
                    if front.1 <= 1
                        || job.cancel.load(Ordering::Acquire)
                        || job.next.load(Ordering::Relaxed) >= job.total
                    {
                        state.batches.pop_front();
                    } else {
                        front.1 -= 1;
                    }
                    if !job.cancel.load(Ordering::Acquire)
                        && job.next.load(Ordering::Relaxed) < job.total
                    {
                        let (done_lock, _) = &job.done_state;
                        let mut active = done_lock.lock().unwrap_or_else(|e| e.into_inner());
                        *active += 1;
                        drop(active);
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
        let _cancel_guard =
            crate::render_cancellation::SharedCancelGuard::bind(Arc::clone(&batch.cancel));
        loop {
            if batch.cancel.load(Ordering::Acquire) {
                break;
            }
            let index = batch.next.fetch_add(1, Ordering::Relaxed);
            if index >= batch.total {
                break;
            }
            (batch.work)(index, &batch.cancel);
        }
        helper_guard.completed_cleanly = true;
    }
}
