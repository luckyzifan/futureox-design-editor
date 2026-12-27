//! CPU compositor buffer accounting. Geometry, decoded assets and encoded output
//! have separate admission limits; this is not a process RSS limit.
use std::sync::{Arc, Mutex};

pub const COMPOSITING_BYTES: usize = 256 * 1024 * 1024;
const SURFACE_WORK_PIXELS: usize = 200_000_000;

#[derive(Default, Clone, Copy)]
pub struct Usage {
    pub live_bytes: usize,
    pub peak_bytes: usize,
    pub live_surface_pixels: usize,
    pub peak_surface_pixels: usize,
    pub allocated_surface_pixels: usize,
    pub rejections: u32,
    pub last_rejection_requested_bytes: usize,
    pub last_rejection_live_bytes: usize,
}

#[derive(Clone)]
pub struct Budget {
    state: Arc<Mutex<Usage>>,
    limit: usize,
}

impl Budget {
    pub fn new(limit: usize) -> Self {
        Self {
            state: Arc::default(),
            limit,
        }
    }

    pub fn reserve(
        &self,
        count: usize,
        element_bytes: usize,
        surface: bool,
    ) -> Result<Allocation, String> {
        let error = || "Compositing memory budget exceeded".to_string();
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Compositing budget lock poisoned")?;
        let Some(bytes) = count.checked_mul(element_bytes) else {
            state.rejections = state.rejections.saturating_add(1);
            state.last_rejection_requested_bytes = usize::MAX;
            state.last_rejection_live_bytes = state.live_bytes;
            return Err(error());
        };
        let Some(live) = state
            .live_bytes
            .checked_add(bytes)
            .filter(|n| *n <= self.limit)
        else {
            state.rejections = state.rejections.saturating_add(1);
            state.last_rejection_requested_bytes = bytes;
            state.last_rejection_live_bytes = state.live_bytes;
            return Err(error());
        };
        let pixels = if surface { count } else { 0 };
        let Some(allocated) = state
            .allocated_surface_pixels
            .checked_add(pixels)
            .filter(|n| *n <= SURFACE_WORK_PIXELS)
        else {
            state.rejections = state.rejections.saturating_add(1);
            state.last_rejection_requested_bytes = bytes;
            state.last_rejection_live_bytes = state.live_bytes;
            return Err("Frame compositing work budget exceeded".to_string());
        };
        state.live_bytes = live;
        state.peak_bytes = state.peak_bytes.max(live);
        state.live_surface_pixels += pixels;
        state.peak_surface_pixels = state.peak_surface_pixels.max(state.live_surface_pixels);
        state.allocated_surface_pixels = allocated;
        Ok(Allocation {
            budget: self.clone(),
            bytes,
            pixels,
        })
    }

    pub fn usage(&self) -> Usage {
        *self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// True when `extra_bytes` and `extra_pixels` can be reserved without
    /// touching the rejection counter. Callers that can fall back must use
    /// this instead of a failed `reserve`, which records a rejection.
    pub fn admits(&self, extra_bytes: usize, extra_pixels: usize) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        state
            .live_bytes
            .checked_add(extra_bytes)
            .is_some_and(|n| n <= self.limit)
            && state
                .allocated_surface_pixels
                .checked_add(extra_pixels)
                .is_some_and(|n| n <= SURFACE_WORK_PIXELS)
    }
}

/// One reservation per owned buffer. Arc<Surface> clones share its reservation;
/// copying pixel storage requires a separate fallible reservation.
pub struct Allocation {
    pub budget: Budget,
    bytes: usize,
    pixels: usize,
}
impl Drop for Allocation {
    fn drop(&mut self) {
        let mut state = self.budget.state.lock().unwrap_or_else(|e| e.into_inner());
        state.live_bytes -= self.bytes;
        state.live_surface_pixels -= self.pixels;
    }
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
/// Resource categories in the shared GPU memory ledger.
pub enum GpuMemoryCategory {
    Texture,
    Buffer,
    FixedArray,
    Blob,
}

/// Live snapshot of the four buckets plus per-bucket and total high-water
/// marks and pressure bookkeeping.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuMemoryUsage {
    pub texture_bytes: u64,
    pub buffer_bytes: u64,
    pub fixed_array_bytes: u64,
    pub blob_bytes: u64,
    pub peak_texture_bytes: u64,
    pub peak_buffer_bytes: u64,
    pub peak_fixed_array_bytes: u64,
    pub peak_blob_bytes: u64,
    /// High-water mark of the four-bucket sum (Figma `dev+2224`, kept with
    /// `i64.gt_u + select` at the texture creation sites).
    pub peak_total_bytes: u64,
    /// Times the `needs_free` decision hook ran the cached-data reclaim
    /// path (Figma `FREE_CACHED_DATA` events).
    pub free_events: u32,
    pub rejections: u32,
    pub last_rejection_requested_bytes: u64,
}

impl GpuMemoryUsage {
    pub fn total_bytes(&self) -> u64 {
        self.texture_bytes
            .saturating_add(self.buffer_bytes)
            .saturating_add(self.fixed_array_bytes)
            .saturating_add(self.blob_bytes)
    }
    fn live_mut(&mut self, category: GpuMemoryCategory) -> &mut u64 {
        match category {
            GpuMemoryCategory::Texture => &mut self.texture_bytes,
            GpuMemoryCategory::Buffer => &mut self.buffer_bytes,
            GpuMemoryCategory::FixedArray => &mut self.fixed_array_bytes,
            GpuMemoryCategory::Blob => &mut self.blob_bytes,
        }
    }
    fn peak_mut(&mut self, category: GpuMemoryCategory) -> &mut u64 {
        match category {
            GpuMemoryCategory::Texture => &mut self.peak_texture_bytes,
            GpuMemoryCategory::Buffer => &mut self.peak_buffer_bytes,
            GpuMemoryCategory::FixedArray => &mut self.peak_fixed_array_bytes,
            GpuMemoryCategory::Blob => &mut self.peak_blob_bytes,
        }
    }
}

/// Default policy limit. Figma derives its limit from an adapter capability
/// query (WebGPU field `[backend+444]`, GL `[[this+32]+188]+96`); wgpu
/// exposes no VRAM byte limit, so this is a fixed admission-policy constant
/// the host may override. 512 MiB comfortably contains the compositor's own
/// 256 MiB surface cap plus the uniform/instance arenas.
pub const DEFAULT_GPU_MEMORY_LIMIT_BYTES: u64 = 512 * 1024 * 1024;

/// Four-bucket GPU memory ledger. `Clone` shares the state, so a native host
/// can install one ledger into both the wgpu device side (which feeds it)
/// and the kernel `Engine` (which exports it).
#[derive(Clone)]
pub struct GpuMemoryLedger {
    state: std::sync::Arc<std::sync::Mutex<GpuMemoryUsage>>,
    limit_bytes: u64,
}

impl Default for GpuMemoryLedger {
    fn default() -> Self {
        Self::new(DEFAULT_GPU_MEMORY_LIMIT_BYTES)
    }
}

impl GpuMemoryLedger {
    pub fn new(limit_bytes: u64) -> Self {
        Self {
            state: std::sync::Arc::default(),
            limit_bytes,
        }
    }

    pub fn limit_bytes(&self) -> u64 {
        self.limit_bytes
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GpuMemoryUsage> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Account an allocation and update category and total peaks.
    pub fn alloc(&self, category: GpuMemoryCategory, bytes: u64) {
        let mut state = self.lock();
        let live = state.live_mut(category).saturating_add(bytes);
        *state.live_mut(category) = live;
        let peak = state.peak_mut(category);
        *peak = (*peak).max(live);
        let total = state.total_bytes();
        state.peak_total_bytes = state.peak_total_bytes.max(total);
    }

    /// Release accounted bytes, saturating at zero.
    pub fn free(&self, category: GpuMemoryCategory, bytes: u64) {
        let mut state = self.lock();
        let live = state.live_mut(category);
        *live = live.saturating_sub(bytes);
    }

    /// Check live usage plus an allocation before creating the resource.
    pub fn would_exceed(&self, delta_bytes: u64) -> bool {
        self.lock().total_bytes().saturating_add(delta_bytes) > self.limit_bytes
    }

    /// Reclaim when current usage reaches the limit; historical peaks do not
    /// keep memory pressure active after reclamation.
    pub fn needs_free(&self) -> bool {
        self.lock().total_bytes() >= self.limit_bytes
    }

    /// Record that the cached-data reclaim path actually ran
    /// (`FREE_CACHED_DATA`). Called by the reclaim site, never by callers
    /// that only observed `needs_free`.
    pub fn note_free_event(&self) {
        self.lock().free_events += 1;
    }

    /// Record an over-limit admission refusal (see `would_exceed`).
    pub fn note_rejection(&self, requested_bytes: u64) {
        let mut state = self.lock();
        state.rejections += 1;
        state.last_rejection_requested_bytes = requested_bytes;
    }

    pub fn usage(&self) -> GpuMemoryUsage {
        *self.lock()
    }
}

#[cfg(test)]
mod gpu_ledger_tests {
    use super::*;

    #[test]
    fn four_buckets_count_independently_and_free_back_to_zero() {
        let ledger = GpuMemoryLedger::new(1 << 30);
        ledger.alloc(GpuMemoryCategory::Texture, 400);
        ledger.alloc(GpuMemoryCategory::Buffer, 100);
        ledger.alloc(GpuMemoryCategory::FixedArray, 7 * 4);
        ledger.alloc(GpuMemoryCategory::Blob, 64);
        let usage = ledger.usage();
        assert_eq!(usage.texture_bytes, 400);
        assert_eq!(usage.buffer_bytes, 100);
        assert_eq!(usage.fixed_array_bytes, 28);
        assert_eq!(usage.blob_bytes, 64);
        assert_eq!(usage.total_bytes(), 592);
        ledger.free(GpuMemoryCategory::Texture, 400);
        ledger.free(GpuMemoryCategory::Buffer, 100);
        ledger.free(GpuMemoryCategory::FixedArray, 28);
        ledger.free(GpuMemoryCategory::Blob, 64);
        let usage = ledger.usage();
        assert_eq!(usage.total_bytes(), 0);
        // Frees never touch peaks: the high-water mark survives.
        assert_eq!(usage.peak_total_bytes, 592);
        assert_eq!(usage.peak_texture_bytes, 400);
        assert_eq!(usage.peak_buffer_bytes, 100);
        assert_eq!(usage.peak_fixed_array_bytes, 28);
        assert_eq!(usage.peak_blob_bytes, 64);
    }

    #[test]
    fn peaks_are_monotonic_and_track_the_bucket_max() {
        let ledger = GpuMemoryLedger::new(1 << 30);
        // The fixed array accumulates across rounds (never freed in the
        // loop); its peak after round r is 4*(1+..+r) = 2r(r+1).
        for round in 1..=4u64 {
            ledger.alloc(GpuMemoryCategory::Texture, 100);
            ledger.alloc(GpuMemoryCategory::FixedArray, round * 4);
            ledger.free(GpuMemoryCategory::Texture, 100);
            let usage = ledger.usage();
            assert_eq!(usage.peak_texture_bytes, 100);
            assert_eq!(usage.peak_fixed_array_bytes, 2 * round * (round + 1));
        }
        let usage = ledger.usage();
        assert_eq!(usage.texture_bytes, 0);
        assert_eq!(usage.fixed_array_bytes, 40);
        // Total peak is the maximum simultaneous sum: round 4 had texture
        // 100 + accumulated fixed arrays 40 live together before the free.
        assert_eq!(usage.peak_total_bytes, 100 + 40);
        // Peaks never decrease: a later allocation below the high-water
        // mark raises the live sum but not the peak.
        let before = usage.peak_total_bytes;
        ledger.alloc(GpuMemoryCategory::Blob, 1);
        assert_eq!(ledger.usage().peak_total_bytes, before);
        assert_eq!(ledger.usage().total_bytes(), 41);
    }

    #[test]
    fn saturating_free_cannot_underflow_the_ledger() {
        let ledger = GpuMemoryLedger::new(1 << 30);
        ledger.alloc(GpuMemoryCategory::Texture, 10);
        ledger.free(GpuMemoryCategory::Texture, 10);
        ledger.free(GpuMemoryCategory::Texture, 10);
        assert_eq!(ledger.usage().texture_bytes, 0);
        assert_eq!(ledger.usage().total_bytes(), 0);
    }

    #[test]
    fn needs_free_clears_after_reclamation_without_erasing_peak() {
        let ledger = GpuMemoryLedger::new(1000);
        assert!(!ledger.needs_free());
        ledger.alloc(GpuMemoryCategory::Texture, 900);
        assert!(!ledger.needs_free());
        assert!(ledger.would_exceed(200));
        assert!(!ledger.would_exceed(50));
        // Cross the limit, then reclaim. The peak survives as telemetry;
        // it must not force every subsequent frame to evict its warm caches.
        ledger.alloc(GpuMemoryCategory::Buffer, 200);
        assert!(ledger.needs_free());
        ledger.free(GpuMemoryCategory::Texture, 900);
        ledger.free(GpuMemoryCategory::Buffer, 200);
        assert!(!ledger.needs_free());
        assert_eq!(ledger.usage().peak_total_bytes, 1100);
        ledger.note_free_event();
        assert_eq!(ledger.usage().free_events, 1);
    }

    #[test]
    fn rejections_stay_observable_like_budget_rejections() {
        let ledger = GpuMemoryLedger::new(100);
        ledger.note_rejection(150);
        ledger.note_rejection(75);
        let usage = ledger.usage();
        assert_eq!(usage.rejections, 2);
        assert_eq!(usage.last_rejection_requested_bytes, 75);
    }

    #[test]
    fn clones_share_one_state() {
        let ledger = GpuMemoryLedger::new(1 << 30);
        let shared = ledger.clone();
        ledger.alloc(GpuMemoryCategory::Blob, 32);
        assert_eq!(shared.usage().blob_bytes, 32);
        shared.free(GpuMemoryCategory::Blob, 32);
        assert_eq!(ledger.usage().total_bytes(), 0);
    }

    #[test]
    fn issue_7990_work_budget_rejection_and_overflow_update_rejections_and_match_admits() {
        // 1. Exhausting SURFACE_WORK_PIXELS must record rejections and last_rejection_*.
        let budget = Budget::new(usize::MAX);
        {
            let first = budget.reserve(100_000_000, 4, true).unwrap();
            drop(first);
            let second = budget.reserve(100_000_000, 4, true).unwrap();
            drop(second);
        }
        assert!(!budget.admits(4, 1));
        assert_eq!(budget.usage().rejections, 0);
        let err = budget.reserve(1, 4, true).err().unwrap();
        assert_eq!(err, "Frame compositing work budget exceeded");
        let usage = budget.usage();
        assert_eq!(usage.rejections, 1);
        assert_eq!(usage.last_rejection_requested_bytes, 4);
        assert_eq!(usage.last_rejection_live_bytes, 0);

        // 2. Overflow boundary: admits() and reserve() must agree when live_bytes + extra overflows.
        let max_budget = Budget::new(usize::MAX);
        let held = max_budget.reserve(10, 1, false).unwrap();
        assert!(!max_budget.admits(usize::MAX, 0));
        assert!(!max_budget.admits(0, usize::MAX));
        assert!(max_budget.reserve(usize::MAX, 1, false).is_err());
        let usage = max_budget.usage();
        assert_eq!(usage.rejections, 1);
        assert_eq!(usage.last_rejection_requested_bytes, usize::MAX);
        assert_eq!(usage.last_rejection_live_bytes, 10);

        // 3. Multiplication overflow in reserve also increments rejections.
        assert!(max_budget.reserve(usize::MAX, 2, false).is_err());
        let usage = max_budget.usage();
        assert_eq!(usage.rejections, 2);
        assert_eq!(usage.last_rejection_requested_bytes, usize::MAX);
        assert_eq!(usage.last_rejection_live_bytes, 10);
        drop(held);
    }
}
