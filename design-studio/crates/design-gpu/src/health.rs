//! Native GPU device health, fault classification, triple error scopes, and
//! bounded cancellable polling (`photocraft` `health.rs` / `paging.rs` pattern).
//!
//! Replaces bare validation-only scopes and unbounded blocking waits:
//! - Watches `Device::set_device_lost_callback` and `on_uncaptured_error`
//!   without panicking.
//! - Classifies `OutOfMemory` separately from unrecoverable `Lost` or generic
//!   driver/validation `Error`.
//! - Uses a single non-blocking poll (`PollType::Poll`) after catching a scoped
//!   error so a wedged/lost device never deadlocks the calling thread.
//! - Polls readbacks in 100 ms cancellable slices with an explicit watchdog.

use std::fmt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Duration of each poll slice during bounded GPU waits (responsive cancellation).
pub const POLL_SLICE: Duration = Duration::from_millis(100);
/// Default watchdog timeout for a single readback band.
pub const DEFAULT_WAIT_TIMEOUT: Duration = Duration::from_secs(10);

/// Outcome of a bounded cancellable wait for submitted GPU work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaitOutcome {
    Finished,
    TimedOut,
    Cancelled,
    Faulted,
}

/// Classified GPU fault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GpuFault {
    /// Device lost (driver reset, OS watchdog kill, explicit destroy).
    Lost(String),
    /// Recoverable out-of-memory error on an otherwise live device.
    OutOfMemory(String),
    /// Validation or internal wgpu error.
    Error(String),
}

impl GpuFault {
    pub fn is_lost(&self) -> bool {
        matches!(self, Self::Lost(_))
    }

    pub fn is_out_of_memory(&self) -> bool {
        matches!(self, Self::OutOfMemory(_))
    }

    pub fn from_wgpu(error: &wgpu::Error) -> Self {
        let text = error.to_string();
        match error {
            wgpu::Error::OutOfMemory { .. } => Self::OutOfMemory(text),
            _ => {
                let lower = text.to_ascii_lowercase();
                if lower.contains("lost") || lower.contains("destroyed") {
                    Self::Lost(text)
                } else {
                    Self::Error(text)
                }
            }
        }
    }
}

impl fmt::Display for GpuFault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Lost(s) if s.is_empty() => f.write_str("GPU device lost"),
            Self::Lost(s) => write!(f, "GPU device lost: {s}"),
            Self::OutOfMemory(s) => write!(f, "GPU out of memory: {s}"),
            Self::Error(s) => write!(f, "GPU error: {s}"),
        }
    }
}

#[derive(Default)]
struct HealthInner {
    faulted: AtomicBool,
    device_lost: AtomicBool,
    error_count: AtomicU64,
    fault: Mutex<Option<GpuFault>>,
}

/// Shared, content-free device health handle attached to one `wgpu::Device`.
#[derive(Clone, Default)]
pub struct DeviceHealth(Arc<HealthInner>);

impl DeviceHealth {
    pub fn new() -> Self {
        Self::default()
    }

    /// Attach device-lost and uncaptured-error watchers to `device`.
    pub fn watch(device: &wgpu::Device) -> Self {
        let health = Self::new();
        let lost_h = health.clone();
        device.set_device_lost_callback(move |reason, message| {
            let detail = if message.is_empty() {
                format!("{reason:?}")
            } else {
                format!("{reason:?}: {message}")
            };
            lost_h.0.device_lost.store(true, Ordering::Release);
            lost_h.mark(GpuFault::Lost(detail));
        });
        let err_h = health.clone();
        device.on_uncaptured_error(Arc::new(move |error: wgpu::Error| {
            err_h.0.error_count.fetch_add(1, Ordering::Relaxed);
            err_h.mark(GpuFault::from_wgpu(&error));
        }));
        health
    }

    pub fn mark(&self, incoming: GpuFault) {
        self.0.faulted.store(true, Ordering::Release);
        if incoming.is_lost() {
            self.0.device_lost.store(true, Ordering::Release);
        }
        let mut guard = self
            .0
            .fault
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        // Preserve the first fault, except allow Lost or OutOfMemory to upgrade
        // an earlier generic Error so callers see the true root cause.
        let replace = match guard.as_ref() {
            None => true,
            Some(GpuFault::Lost(_)) => false,
            Some(GpuFault::OutOfMemory(_)) => incoming.is_lost(),
            Some(GpuFault::Error(_)) => incoming.is_lost() || incoming.is_out_of_memory(),
        };
        if replace {
            *guard = Some(incoming);
        }
    }

    pub fn lost(&self) -> bool {
        self.0.device_lost.load(Ordering::Acquire)
    }

    pub fn fault(&self) -> Option<GpuFault> {
        if !self.0.faulted.load(Ordering::Acquire) {
            return None;
        }
        self.0
            .fault
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clone()
    }

    pub fn error_count(&self) -> u64 {
        self.0.error_count.load(Ordering::Relaxed)
    }

    /// Clear a recoverable `OutOfMemory` fault after freeing VRAM so callers
    /// can retry. Never clears `Lost` or `Error`.
    pub fn clear_recoverable_oom(&self) -> bool {
        let mut guard = self
            .0
            .fault
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if guard.as_ref().is_some_and(GpuFault::is_out_of_memory) && !self.lost() {
            *guard = None;
            self.0.faulted.store(false, Ordering::Release);
            return true;
        }
        false
    }

    /// Record an error caught by a wgpu error scope after a single non-blocking
    /// poll (never `PollType::Wait`, which could deadlock on a lost device).
    pub fn caught(&self, device: &wgpu::Device, error: &wgpu::Error) {
        if !self.lost() {
            self.poll_nonblocking(device);
        }
        if !self.lost() {
            self.0.error_count.fetch_add(1, Ordering::Relaxed);
            self.mark(GpuFault::from_wgpu(error));
        }
    }

    /// Single non-blocking device poll guarded against lost-device panics.
    pub fn poll_nonblocking(&self, device: &wgpu::Device) {
        if self.lost() {
            return;
        }
        let polled = catch_unwind(AssertUnwindSafe(|| device.poll(wgpu::PollType::Poll)));
        match polled {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => self.mark(GpuFault::Lost(format!("poll failed: {e}"))),
            Err(_) => self.mark(GpuFault::Lost("device poll panicked".into())),
        }
    }

    /// Wait for `done` to become true by polling in bounded 100 ms cancellable
    /// slices up to `timeout`. Never blocks indefinitely on a hung device.
    pub fn poll_cancellable(
        &self,
        device: &wgpu::Device,
        done: &AtomicBool,
        timeout: Duration,
        cancel: Option<&AtomicBool>,
    ) -> WaitOutcome {
        let deadline = Instant::now() + timeout;
        loop {
            if done.load(Ordering::Acquire) {
                return WaitOutcome::Finished;
            }
            if self.fault().is_some() {
                return WaitOutcome::Faulted;
            }
            if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                return WaitOutcome::Cancelled;
            }
            let now = Instant::now();
            if now >= deadline {
                return WaitOutcome::TimedOut;
            }
            let slice = POLL_SLICE.min(deadline.saturating_duration_since(now));
            let polled = catch_unwind(AssertUnwindSafe(|| {
                device.poll(wgpu::PollType::Wait {
                    submission_index: None,
                    timeout: Some(slice),
                })
            }));
            match polled {
                Ok(Ok(_)) => {}
                Ok(Err(_)) => {
                    // Timeout on one slice is expected; re-check done/cancel/deadline.
                }
                Err(_) => {
                    self.mark(GpuFault::Lost("device poll panicked".into()));
                    return WaitOutcome::Faulted;
                }
            }
        }
    }
}

/// Push all three wgpu error scopes (`Validation`, `Internal`, `OutOfMemory`)
/// so no GPU error escapes unclassified during synchronous native operations.
pub struct TripleErrorScope {
    validation: wgpu::ErrorScopeGuard,
    internal: wgpu::ErrorScopeGuard,
    oom: wgpu::ErrorScopeGuard,
}

impl TripleErrorScope {
    pub fn push(device: &wgpu::Device) -> Self {
        let oom = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let internal = device.push_error_scope(wgpu::ErrorFilter::Internal);
        let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
        Self {
            validation,
            internal,
            oom,
        }
    }

    /// Pop all three scopes in LIFO order and report the most severe error
    /// (preferring `OutOfMemory` / `Lost` over downstream validation errors).
    pub async fn pop(self, device: &wgpu::Device, health: &DeviceHealth) -> Option<wgpu::Error> {
        let e_val = self.validation.pop().await;
        let e_int = self.internal.pop().await;
        let e_oom = self.oom.pop().await;
        for err in [&e_oom, &e_int, &e_val].into_iter().flatten() {
            health.caught(device, err);
        }
        e_oom.or(e_int).or(e_val)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fault_precedence_upgrades_generic_error_to_oom_or_lost_and_recovers_oom_only() {
        let h = DeviceHealth::new();
        assert!(h.fault().is_none());

        h.mark(GpuFault::Error("validation".into()));
        assert!(!h.clear_recoverable_oom());
        assert!(matches!(h.fault(), Some(GpuFault::Error(_))));

        // OOM upgrades generic error and can be explicitly cleared after reclaim.
        h.mark(GpuFault::OutOfMemory("alloc failed".into()));
        assert!(matches!(h.fault(), Some(GpuFault::OutOfMemory(_))));
        assert!(h.clear_recoverable_oom());
        assert!(h.fault().is_none());

        // Lost is terminal and never cleared.
        h.mark(GpuFault::Lost("reset".into()));
        assert!(h.lost());
        assert!(!h.clear_recoverable_oom());
        h.mark(GpuFault::OutOfMemory("after lost".into()));
        assert!(matches!(h.fault(), Some(GpuFault::Lost(_))));
    }
}
