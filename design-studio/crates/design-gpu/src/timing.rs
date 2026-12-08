//! Non-blocking multi-flush GPU execution timer using `wgpu` timestamp queries
//! (`photocraft/crates/gpu/src/timing.rs` pattern).
//!
//! Design contracts (`AGENTS.md` principles #4 & #5):
//! - **Disabled by default** (opt-in diagnostic via `NativeGpu::set_gpu_timing_enabled`).
//! - **Fixed 1 KiB bounded buffer** (`SPANS = 64`, allocated once per device, never
//!   reallocated on resize) and completely **content-free** (only `ms`, `px`, `spans`).
//! - **Never blocks** the pipeline: timestamps land asynchronously 1-2 frames later,
//!   carrying the exact pixel count `px` of the render they measured.
//! - **Honest scope**: returns `None` when the adapter lacks `TIMESTAMP_QUERY` or
//!   `TIMESTAMP_QUERY_INSIDE_ENCODERS`, never fabricating an estimate.

use serde::Serialize;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

/// Required `wgpu::Features` for encoder-level timestamp spans.
pub const TIMESTAMP_FEATURES: wgpu::Features = wgpu::Features::TIMESTAMP_QUERY
    .union(wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS);

/// Maximum encoder spans per measured frame (1 KiB query/readback buffers).
const SPANS: u32 = 64;
/// Reject wrapped or corrupted timestamp totals above 10 minutes.
const SANE_MAX_MS: f64 = 600_000.0;

const UNMAPPED: u8 = 0;
const MAPPED: u8 = 1;
const FAILED: u8 = 2;

/// Content-free GPU execution timing for one completed render.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct GpuTiming {
    /// Total GPU execution time across all command buffers of that render (ms).
    pub ms: f64,
    /// Pixels composited by that render (prevents cross-frame misattribution).
    pub px: u64,
    /// Number of command-buffer spans summed (1 unless flushed mid-frame).
    pub spans: u32,
}

/// Reusable non-blocking timestamp query manager for one `wgpu::Device`.
pub struct GpuTimer {
    set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    read: wgpu::Buffer,
    period_ns: f32,
    written: u32,
    open: bool,
    px: u64,
    overflowed: bool,
    flushed: bool,
    stopped: bool,
    in_flight: Option<(u32, u64, Arc<AtomicU8>)>,
    unmapped: bool,
    ready: Option<GpuTiming>,
}

impl GpuTimer {
    /// Create a timer if `device` supports encoder timestamp queries and reports
    /// a valid positive tick period; otherwise returns `None`.
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Option<Self> {
        if !device.features().contains(TIMESTAMP_FEATURES) {
            return None;
        }
        let period_ns = queue.get_timestamp_period();
        if !period_ns.is_finite() || period_ns <= 0.0 {
            return None;
        }
        let bytes = u64::from(SPANS) * 2 * 8;
        Some(Self {
            set: device.create_query_set(&wgpu::QuerySetDescriptor {
                label: Some("design_gpu_timestamp_set"),
                ty: wgpu::QueryType::Timestamp,
                count: SPANS * 2,
            }),
            resolve: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("design_gpu_timestamp_resolve"),
                size: bytes,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            }),
            read: device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("design_gpu_timestamp_read"),
                size: bytes,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }),
            period_ns,
            written: 0,
            open: false,
            px: 0,
            overflowed: false,
            flushed: false,
            stopped: false,
            in_flight: None,
            unmapped: false,
            ready: None,
        })
    }

    pub fn busy(&self) -> bool {
        self.in_flight.is_some()
    }

    /// Open a new render measurement (skipped if a prior readback is still in flight).
    pub fn start(&mut self, encoder: &mut wgpu::CommandEncoder, px: u64) {
        if self.stopped || self.in_flight.is_some() || self.open {
            return;
        }
        self.written = 0;
        self.overflowed = false;
        self.flushed = false;
        self.px = px;
        self.open = true;
        self.stamp(encoder);
    }

    /// Close the span in `done` before an intermediate flush and reopen in `next`.
    pub fn split(&mut self, done: &mut wgpu::CommandEncoder, next: &mut wgpu::CommandEncoder) {
        if !self.open {
            return;
        }
        self.stamp(done);
        self.stamp(next);
        self.flushed = true;
    }

    /// Close the final span and record resolve + copy into `encoder` prior to submit.
    pub fn finish(&mut self, encoder: &mut wgpu::CommandEncoder) {
        if !self.open {
            return;
        }
        self.stamp(encoder);
        self.open = false;
        let count = self.written;
        if self.overflowed || count < 2 || !count.is_multiple_of(2) {
            self.abandon();
            return;
        }
        let bytes = u64::from(count) * 8;
        encoder.resolve_query_set(&self.set, 0..count, &self.resolve, 0);
        encoder.copy_buffer_to_buffer(&self.resolve, 0, &self.read, 0, bytes);
        self.in_flight = Some((count, self.px, Arc::new(AtomicU8::new(UNMAPPED))));
        self.unmapped = true;
        self.written = 0;
        self.flushed = false;
    }

    /// Start async mapping right after `queue.submit(...)` without blocking.
    pub fn submitted(&mut self) {
        if !self.unmapped {
            return;
        }
        self.unmapped = false;
        let Some((count, _, flag)) = &self.in_flight else {
            return;
        };
        let bytes = u64::from(*count) * 8;
        let flag = flag.clone();
        self.read
            .slice(0..bytes)
            .map_async(wgpu::MapMode::Read, move |res| {
                flag.store(if res.is_ok() { MAPPED } else { FAILED }, Ordering::Release);
            });
    }

    /// Abandon an incomplete recording (if already flushed, stop future writes to
    /// prevent overwriting live query slots on the GPU).
    pub fn cancel(&mut self) {
        self.open = false;
        self.abandon();
    }

    fn abandon(&mut self) {
        self.stopped |= self.flushed;
        self.written = 0;
        self.overflowed = false;
        self.flushed = false;
    }

    /// Harvest a completed async timestamp readback if ready (non-blocking).
    pub fn collect(&mut self) {
        let Some((count, px, flag)) = &self.in_flight else {
            return;
        };
        let state = flag.load(Ordering::Acquire);
        if state == UNMAPPED {
            return;
        }
        let (count, px) = (*count, *px);
        self.in_flight = None;
        if state != MAPPED {
            return;
        }
        let bytes = u64::from(count) * 8;
        let timing = match self.read.get_mapped_range(0..bytes) {
            Ok(slice) => {
                let ticks: Vec<u64> = slice
                    .chunks_exact(8)
                    .map(|c| u64::from_le_bytes(c.try_into().expect("u64 timestamp")))
                    .collect();
                sum_spans_ms(&ticks, self.period_ns).map(|ms| GpuTiming {
                    ms,
                    px,
                    spans: count / 2,
                })
            }
            Err(_) => None,
        };
        self.read.unmap();
        if let Some(t) = timing {
            self.ready = Some(t);
        }
    }

    pub fn take(&mut self) -> Option<GpuTiming> {
        self.collect();
        self.ready.take()
    }

    fn stamp(&mut self, encoder: &mut wgpu::CommandEncoder) {
        if self.written < SPANS * 2 {
            encoder.write_timestamp(&self.set, self.written);
            self.written += 1;
        } else {
            self.overflowed = true;
        }
    }
}

/// Sum `[start_i, end_i]` tick pairs into milliseconds, rejecting reversed or
/// out-of-range wrapped timestamps cleanly.
pub(crate) fn sum_spans_ms(ticks: &[u64], period_ns: f32) -> Option<f64> {
    if ticks.len() < 2 || !ticks.len().is_multiple_of(2) || !period_ns.is_finite() || period_ns <= 0.0
    {
        return None;
    }
    let mut total_ticks = 0u128;
    for pair in ticks.chunks_exact(2) {
        let delta = pair[1].checked_sub(pair[0])?;
        total_ticks = total_ticks.checked_add(u128::from(delta))?;
    }
    let ms = (total_ticks as f64) * f64::from(period_ns) * 1e-6;
    (ms.is_finite() && (0.0..=SANE_MAX_MS).contains(&ms)).then_some(ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sum_spans_ms_sums_multi_flush_pairs_and_rejects_corrupt_ticks() {
        // Two spans: 1_000_000 ns (1 ms) + 2_500_000 ns (2.5 ms) = 3.5 ms at 1 ns/tick.
        let ms = sum_spans_ms(&[100, 1_000_100, 5_000_000, 7_500_000], 1.0).unwrap();
        assert!((ms - 3.5).abs() < 1e-9);
        // Reversed pair rejected cleanly.
        assert!(sum_spans_ms(&[500, 100], 1.0).is_none());
        // Odd count rejected cleanly.
        assert!(sum_spans_ms(&[100, 200, 300], 1.0).is_none());
        // Garbage overflow rejected cleanly.
        assert!(sum_spans_ms(&[0, u64::MAX], 1000.0).is_none());
    }
}
