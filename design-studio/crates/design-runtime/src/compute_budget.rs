//! Host-owned shared compute budget and foreground activity hint.
//!
//! Native fan-out callers reserve helper threads from one process-wide budget
//! derived only from the host's parallelism, optionally pinned by the trusted
//! launcher through `CORE_COMPUTE_WORKERS`. Document fields, render options and
//! RPC arguments never set policy. Admission is non-blocking and partial: a
//! caller receives between one (inline) and its requested worker count, so a
//! saturated or nested fan-out runs on the calling thread instead of
//! deadlocking or spawning oversubscribed helpers. Permits are thread-bound
//! RAII guards that restore both the shared helper count and the thread-local
//! nested-fan-out marker on drop, including during unwinding.

use std::cell::Cell;
use std::marker::PhantomData;
use std::rc::Rc;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Trusted host override for the process compute worker limit.
pub const WORKERS_ENV: &str = "CORE_COMPUTE_WORKERS";
/// Sanity bound so a malformed override cannot create an unbounded budget.
pub const MAX_WORKERS: usize = 16;

#[cfg(any(not(target_arch = "wasm32"), test))]
const PLATFORM_WORKER_CAP: usize = if cfg!(windows) { 16 } else { 8 };

#[cfg(any(not(target_arch = "wasm32"), test))]
fn resolve_worker_limit(available: usize, override_text: Option<&str>) -> usize {
    let detected = available.clamp(1, PLATFORM_WORKER_CAP);
    match override_text {
        Some(text) => text
            .trim()
            .parse::<usize>()
            .ok()
            .filter(|workers| (1..=MAX_WORKERS).contains(workers))
            .unwrap_or(1),
        None => detected,
    }
}

fn detected_worker_limit() -> usize {
    #[cfg(target_arch = "wasm32")]
    {
        1
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let available = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1);
        let override_text = std::env::var(WORKERS_ENV).ok();
        resolve_worker_limit(available, override_text.as_deref())
    }
}

/// Shared helper-thread budget. `worker_limit` counts the calling participant
/// plus admitted helpers, matching the native worker-pool convention.
pub struct ComputeBudget {
    helper_limit: usize,
    active_helpers: AtomicUsize,
}

impl ComputeBudget {
    fn with_workers(worker_limit: usize) -> Self {
        let worker_limit = worker_limit.clamp(1, MAX_WORKERS);
        Self {
            helper_limit: worker_limit - 1,
            active_helpers: AtomicUsize::new(0),
        }
    }

    /// Host-owned ceiling for concurrent participants, including the caller.
    pub fn worker_limit(&self) -> usize {
        self.helper_limit + 1
    }

    /// Host-owned ceiling for concurrent helper threads.
    pub fn helper_limit(&self) -> usize {
        self.helper_limit
    }

    /// Helpers currently reserved across all threads.
    pub fn active_helpers(&self) -> usize {
        self.active_helpers.load(Ordering::Acquire)
    }

    /// Non-blocking admission for a fan-out that wants `requested_workers`
    /// participants including the calling thread. Nested entry on the same
    /// thread always yields an inline permit (`workers() == 1`); otherwise up
    /// to the requested helpers are reserved from the shared host budget.
    pub fn enter(&self, requested_workers: usize) -> ComputePermit<'_> {
        let nested = ENTERED.with(|depth| {
            let previous = depth.get();
            depth.set(previous.saturating_add(1));
            previous > 0
        });
        let requested_helpers = requested_workers.saturating_sub(1).min(self.helper_limit);
        let helpers = if nested || requested_helpers == 0 {
            0
        } else {
            self.reserve(requested_helpers)
        };
        ComputePermit {
            budget: self,
            helpers,
            _thread_bound: PhantomData,
        }
    }

    fn reserve(&self, max_helpers: usize) -> usize {
        let mut active = self.active_helpers.load(Ordering::Relaxed);
        loop {
            let available = self.helper_limit.saturating_sub(active);
            let take = max_helpers.min(available);
            if take == 0 {
                return 0;
            }
            match self.active_helpers.compare_exchange_weak(
                active,
                active + take,
                Ordering::AcqRel,
                Ordering::Relaxed,
            ) {
                Ok(_) => return take,
                Err(next) => active = next,
            }
        }
    }
}

std::thread_local! {
    static ENTERED: Cell<usize> = const { Cell::new(0) };
    static FOREGROUND_SCOPES: Cell<usize> = const { Cell::new(0) };
}

static GLOBAL_BUDGET: OnceLock<ComputeBudget> = OnceLock::new();

/// The process-wide host-owned compute budget.
pub fn global() -> &'static ComputeBudget {
    GLOBAL_BUDGET.get_or_init(|| ComputeBudget::with_workers(detected_worker_limit()))
}

/// RAII reservation returned by [`ComputeBudget::enter`]. It is bound to the
/// entering thread; callers read [`Self::workers`] and keep it alive around
/// their fan-out until helper work has joined.
pub struct ComputePermit<'a> {
    budget: &'a ComputeBudget,
    helpers: usize,
    _thread_bound: PhantomData<Rc<()>>,
}

impl ComputePermit<'_> {
    /// Total participants admitted for this fan-out, including the caller.
    pub fn workers(&self) -> usize {
        self.helpers + 1
    }

    /// Helper threads reserved from the shared budget.
    pub fn helpers(&self) -> usize {
        self.helpers
    }

    /// `true` when the fan-out must stay on the calling thread.
    pub fn runs_inline(&self) -> bool {
        self.helpers == 0
    }
}

impl Drop for ComputePermit<'_> {
    fn drop(&mut self) {
        if self.helpers > 0 {
            self.budget
                .active_helpers
                .fetch_sub(self.helpers, Ordering::AcqRel);
        }
        ENTERED.with(|depth| depth.set(depth.get().saturating_sub(1)));
    }
}

static FOREGROUND_TOTAL: AtomicUsize = AtomicUsize::new(0);

/// Marks the calling thread as executing host foreground work. Speculative
/// background fan-out can yield while another thread owns a foreground scope.
/// The guard is thread-bound and restores its count on drop.
pub struct ForegroundScope {
    _thread_bound: PhantomData<Rc<()>>,
}

/// Enter a host foreground scope on the calling thread.
pub fn foreground_scope() -> ForegroundScope {
    FOREGROUND_SCOPES.with(|count| count.set(count.get().saturating_add(1)));
    FOREGROUND_TOTAL.fetch_add(1, Ordering::AcqRel);
    ForegroundScope {
        _thread_bound: PhantomData,
    }
}

impl Drop for ForegroundScope {
    fn drop(&mut self) {
        FOREGROUND_TOTAL.fetch_sub(1, Ordering::AcqRel);
        FOREGROUND_SCOPES.with(|count| count.set(count.get().saturating_sub(1)));
    }
}

/// `true` when a foreground scope is active on another thread. The calling
/// thread's own scopes (including nested ones) do not count as busy.
pub fn foreground_busy() -> bool {
    let own = FOREGROUND_SCOPES.with(Cell::get);
    FOREGROUND_TOTAL.load(Ordering::Acquire) > own
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier, mpsc};
    use std::time::Duration;

    #[test]
    fn resolve_worker_limit_is_host_owned_and_invalid_overrides_fail_closed() {
        assert_eq!(resolve_worker_limit(0, None), 1);
        assert_eq!(resolve_worker_limit(4, None), 4.min(PLATFORM_WORKER_CAP));
        assert_eq!(resolve_worker_limit(usize::MAX, None), PLATFORM_WORKER_CAP);
        assert_eq!(resolve_worker_limit(4, Some("2")), 2);
        assert_eq!(resolve_worker_limit(4, Some(" 3 ")), 3);
        assert_eq!(resolve_worker_limit(4, Some("16")), MAX_WORKERS);
        for invalid in ["0", "-1", "lots", "", "17", "999999999999999999999"] {
            assert_eq!(
                resolve_worker_limit(4, Some(invalid)),
                1,
                "invalid override {invalid:?} did not fail closed"
            );
        }
    }

    #[test]
    fn nested_fanout_is_inline_and_restores_thread_depth() {
        let budget = ComputeBudget::with_workers(4);
        let outer = budget.enter(3);
        assert_eq!(outer.workers(), 3);
        assert_eq!(budget.active_helpers(), 2);
        let inner = budget.enter(3);
        assert_eq!(inner.workers(), 1);
        assert!(inner.runs_inline());
        assert_eq!(budget.active_helpers(), 2);
        drop(inner);
        assert_eq!(budget.active_helpers(), 2);
        drop(outer);
        assert_eq!(budget.active_helpers(), 0);
        let again = budget.enter(4);
        assert_eq!(again.workers(), 4);
        drop(again);
        assert_eq!(budget.active_helpers(), 0);
    }

    #[test]
    fn partial_admission_and_release_are_bounded_across_threads() {
        let budget = Arc::new(ComputeBudget::with_workers(4));
        let held = budget.enter(3);
        assert_eq!(held.workers(), 3);
        assert_eq!(budget.active_helpers(), 2);

        let (ready_tx, ready) = mpsc::channel();
        let (release_tx, release) = mpsc::channel::<()>();
        let first_budget = Arc::clone(&budget);
        let first_ready = ready_tx.clone();
        let first = std::thread::spawn(move || {
            let permit = first_budget.enter(3);
            first_ready.send(permit.workers()).unwrap();
            let _ = release.recv();
            drop(permit);
        });
        assert_eq!(ready.recv_timeout(Duration::from_secs(10)).unwrap(), 2);
        assert_eq!(budget.active_helpers(), 3);

        let (second_tx, second_release) = mpsc::channel::<()>();
        let second_budget = Arc::clone(&budget);
        let second = std::thread::spawn(move || {
            let permit = second_budget.enter(3);
            ready_tx.send(permit.workers()).unwrap();
            let _ = second_release.recv();
            drop(permit);
        });
        assert_eq!(ready.recv_timeout(Duration::from_secs(10)).unwrap(), 1);
        assert_eq!(budget.active_helpers(), 3);
        assert!(budget.active_helpers() <= budget.helper_limit());

        drop(release_tx);
        drop(second_tx);
        first.join().unwrap();
        second.join().unwrap();
        drop(held);
        assert_eq!(budget.active_helpers(), 0);
        let full = budget.enter(4);
        assert_eq!(full.workers(), 4);
        drop(full);
        assert_eq!(budget.active_helpers(), 0);
    }

    #[test]
    fn concurrent_admission_never_exceeds_the_shared_helper_limit() {
        const THREADS: usize = 8;
        let budget = Arc::new(ComputeBudget::with_workers(4));
        let gate = Arc::new(Barrier::new(THREADS + 1));
        let release = Arc::new(Barrier::new(THREADS + 1));
        let (ready_tx, ready) = mpsc::channel();
        let mut handles = Vec::new();
        for _ in 0..THREADS {
            let budget = Arc::clone(&budget);
            let gate = Arc::clone(&gate);
            let release = Arc::clone(&release);
            let ready_tx = ready_tx.clone();
            handles.push(std::thread::spawn(move || {
                let permit = budget.enter(4);
                let workers = permit.workers();
                ready_tx.send(workers).unwrap();
                gate.wait();
                release.wait();
                drop(permit);
            }));
        }
        drop(ready_tx);
        let granted: Vec<usize> = (0..THREADS)
            .map(|_| {
                ready
                    .recv_timeout(Duration::from_secs(10))
                    .expect("admission thread")
            })
            .collect();
        assert!(granted.iter().all(|&workers| (1..=4).contains(&workers)));
        let helpers: usize = granted.iter().map(|workers| workers - 1).sum();
        assert_eq!(helpers, budget.helper_limit());
        assert!(budget.active_helpers() <= budget.helper_limit());
        gate.wait();
        release.wait();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(budget.active_helpers(), 0);
    }

    #[test]
    fn admission_releases_on_unwind_and_cancellation_scope() {
        let budget = ComputeBudget::with_workers(3);
        let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _permit = budget.enter(3);
            assert_eq!(budget.active_helpers(), 2);
            panic!("unwind admission");
        }));
        assert!(unwound.is_err());
        assert_eq!(budget.active_helpers(), 0);

        let permit = budget.enter(2);
        assert_eq!(permit.workers(), 2);
        let cancelled = crate::render_cancellation::with_probe(
            || true,
            || {
                crate::render_cancellation::checkpoint()?;
                crate::render_cancellation::checkpoint()
            },
        );
        assert_eq!(
            cancelled.unwrap_err(),
            crate::error_codes::PREVIEW_CANCELLED
        );
        drop(permit);
        assert_eq!(budget.active_helpers(), 0);
        let full = budget.enter(3);
        assert_eq!(full.workers(), 3, "thread depth restored after unwind");
        drop(full);
        assert_eq!(budget.active_helpers(), 0);
    }

    #[test]
    fn foreground_scope_marks_only_other_threads_busy() {
        assert!(!foreground_busy());
        let scope = foreground_scope();
        assert!(!foreground_busy());
        let nested = foreground_scope();
        assert!(!foreground_busy());
        drop(nested);

        let (ready_tx, ready) = mpsc::channel();
        let (release_tx, release) = mpsc::channel::<()>();
        let handle = std::thread::spawn(move || {
            let _scope = foreground_scope();
            ready_tx.send(()).unwrap();
            let _ = release.recv();
        });
        ready.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(foreground_busy());
        drop(scope);
        drop(release_tx);
        handle.join().unwrap();
        assert!(!foreground_busy());
    }

    #[test]
    fn global_budget_respects_the_host_worker_ceiling() {
        let budget = global();
        assert!((1..=MAX_WORKERS).contains(&budget.worker_limit()));
        assert_eq!(budget.helper_limit() + 1, budget.worker_limit());
        assert!(budget.active_helpers() <= budget.helper_limit());
        assert_eq!(global().worker_limit(), budget.worker_limit());
    }
}
