//! Bounded `MAP_READ` staging buffer pool and batched rectangle readback helpers.
//!
//! Reusing unmapped staging buffers across frames eliminates per-frame Metal/DX12
//! host-visible buffer creation while preserving exact `GpuMemoryCategory::Blob`
//! ledger accounting (every checkout allocates and every RAII drop frees).
use futureox_design_kernel::{
    math::Rect,
    memory::{GpuMemoryCategory, GpuMemoryLedger},
};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

/// Maximum number of `MAP_READ` staging buffers retained across readbacks
/// (covers both serial single-buffer and 2-buffer pipelined readback).
pub(super) const MAX_POOLED_READBACK_BUFFERS: usize = 2;

// Keep the minimum submission count. Splitting a 33 MiB transfer into
// two even bands saves close to 16 MiB per lease over a 32 + 1 split.
pub(super) fn band_height(height: u32, stride: u32, limit: u64) -> u32 {
    if stride == 0 || height == 0 {
        return 0;
    }
    let max = (limit / u64::from(stride)).min(u64::from(height)) as u32;
    if cfg!(windows) && max > 0 {
        height.div_ceil(height.div_ceil(max))
    } else {
        max
    }
}

pub(super) fn second_band_bytes(height: u32, rows: u32, stride: u32) -> u64 {
    let second = if cfg!(windows) {
        height.saturating_sub(rows).min(rows)
    } else {
        rows
    };
    u64::from(second) * u64::from(stride)
}

/// Select the smallest pooled staging buffer whose capacity fits `needed`
/// without exceeding `2 * needed` (avoids pinning a huge buffer for a tiny read).
pub(super) fn select_pooled_slot(sizes: &[u64], needed: u64) -> Option<usize> {
    if needed == 0 {
        return None;
    }
    let max_acceptable = needed.saturating_mul(2);
    sizes
        .iter()
        .enumerate()
        .filter(|(_, size)| **size >= needed && **size <= max_acceptable)
        .min_by_key(|(_, size)| **size)
        .map(|(index, _)| index)
}

/// Whether a returned staging buffer fits within the bounded pool limits.
pub(super) fn can_pool_buffer(count: usize, total_bytes: u64, size: u64, max_bytes: u64) -> bool {
    size > 0 && count < MAX_POOLED_READBACK_BUFFERS && total_bytes.saturating_add(size) <= max_bytes
}

/// Bounded device-owned pool of unmapped `COPY_DST | MAP_READ` staging buffers.
pub(super) struct ReadbackStagingPool {
    buffers: Vec<(u64, wgpu::Buffer)>,
    total_bytes: u64,
    max_bytes: u64,
}

impl ReadbackStagingPool {
    pub(super) fn new(max_bytes: u64) -> Self {
        Self {
            buffers: Vec::with_capacity(MAX_POOLED_READBACK_BUFFERS),
            total_bytes: 0,
            max_bytes,
        }
    }

    #[cfg(windows)]
    pub(super) fn set_limit(&mut self, bytes: u64) {
        self.max_bytes = bytes;
        while self.total_bytes > bytes {
            self.evict_largest();
        }
    }

    #[cfg(windows)]
    fn evict_largest(&mut self) {
        let index = self
            .buffers
            .iter()
            .enumerate()
            .max_by_key(|(_, slot)| slot.0)
            .unwrap()
            .0;
        self.total_bytes -= self.buffers.swap_remove(index).0;
    }

    pub(super) fn acquire(&mut self, needed: u64) -> Option<(u64, wgpu::Buffer)> {
        let mut sizes = [0; MAX_POOLED_READBACK_BUFFERS];
        for (dst, (size, _)) in sizes.iter_mut().zip(&self.buffers) {
            *dst = *size;
        }
        let Some(index) = select_pooled_slot(&sizes, needed) else {
            // An incompatible full pool would otherwise force one new GPU
            // allocation per frame forever. Discard stale leases before
            // allocation and leave room for this size on return.
            #[cfg(windows)]
            if needed > 0 && needed <= self.max_bytes {
                while !can_pool_buffer(self.buffers.len(), self.total_bytes, needed, self.max_bytes)
                {
                    self.evict_largest();
                }
            }
            return None;
        };
        let (size, buffer) = self.buffers.swap_remove(index);
        self.total_bytes = self.total_bytes.saturating_sub(size);
        Some((size, buffer))
    }

    pub(super) fn release(&mut self, size: u64, buffer: wgpu::Buffer) {
        if can_pool_buffer(self.buffers.len(), self.total_bytes, size, self.max_bytes) {
            self.total_bytes += size;
            self.buffers.push((size, buffer));
        }
    }

    pub(super) fn clear(&mut self) {
        self.buffers.clear();
        self.total_bytes = 0;
    }
}

/// RAII staging-buffer lease backed by [`ReadbackStagingPool`].
///
/// Charges `GpuMemoryCategory::Blob` on acquire and always frees the exact same
/// byte count on drop. Returns the underlying `wgpu::Buffer` to the pool ONLY
/// when it is guaranteed unmapped, the device is not lost, and `ledger.needs_free()`
/// is false.
pub(super) struct PooledReadbackBuffer {
    buffer: Option<wgpu::Buffer>,
    size: u64,
    may_be_mapped: AtomicBool,
    pool: Arc<Mutex<ReadbackStagingPool>>,
    device_lost: Arc<AtomicBool>,
    ledger: GpuMemoryLedger,
}

impl PooledReadbackBuffer {
    pub(super) fn acquire(
        device: &wgpu::Device,
        pool: &Arc<Mutex<ReadbackStagingPool>>,
        device_lost: &Arc<AtomicBool>,
        ledger: &GpuMemoryLedger,
        needed: u64,
        label: &'static str,
    ) -> Self {
        let pooled = if !device_lost.load(Ordering::Acquire) && !ledger.needs_free() {
            pool.lock().ok().and_then(|mut guard| guard.acquire(needed))
        } else {
            None
        };
        let (size, buffer) = match pooled {
            Some(hit) => hit,
            None => (
                needed,
                device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some(label),
                    size: needed,
                    usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                    mapped_at_creation: false,
                }),
            ),
        };
        ledger.alloc(GpuMemoryCategory::Blob, size);
        Self {
            buffer: Some(buffer),
            size,
            may_be_mapped: AtomicBool::new(false),
            pool: Arc::clone(pool),
            device_lost: Arc::clone(device_lost),
            ledger: ledger.clone(),
        }
    }

    #[inline]
    pub(super) fn buffer(&self) -> &wgpu::Buffer {
        self.buffer
            .as_ref()
            .expect("pooled readback buffer live until drop")
    }

    #[inline]
    pub(super) fn mark_mapped(&self, mapped: bool) {
        self.may_be_mapped.store(mapped, Ordering::Release);
    }
}

impl Drop for PooledReadbackBuffer {
    fn drop(&mut self) {
        if let Some(buffer) = self.buffer.take() {
            let can_recycle = !self.may_be_mapped.load(Ordering::Acquire)
                && !self.device_lost.load(Ordering::Acquire)
                && !self.ledger.needs_free();
            if can_recycle && let Ok(mut guard) = self.pool.lock() {
                guard.release(self.size, buffer);
            }
        }
        self.ledger.free(GpuMemoryCategory::Blob, self.size);
    }
}

/// Padded row stride of a texture readback: wgpu requires every row of a
/// texture-to-buffer copy to begin on a [`wgpu::COPY_BYTES_PER_ROW_ALIGNMENT`]
/// boundary. A 512-pixel RGBA tile is already aligned, a 100-pixel one is not.
pub(crate) fn readback_stride(width: u32, bytes_per_pixel: u32) -> u32 {
    (width * bytes_per_pixel).div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
        * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT
}

/// Placement of one rectangle inside a batched readback staging buffer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ReadbackSlot {
    pub offset: u64,
    pub stride: u32,
    pub width: u32,
    pub height: u32,
    pub bytes_per_pixel: u32,
}

impl ReadbackSlot {
    pub(crate) fn bytes(&self) -> u64 {
        u64::from(self.stride) * u64::from(self.height)
    }
}

/// Pack `rects` one after another, each row padded to the copy alignment.
/// Offsets are therefore multiples of 256, which satisfies the buffer copy
/// alignment. Every rectangle needs a non-empty size; an empty plan is an
/// error because a zero-length staging buffer cannot be mapped.
pub(crate) fn readback_plan(
    rects: &[Rect],
    bytes_per_pixel: u32,
) -> Result<(u64, Vec<ReadbackSlot>), String> {
    if rects.is_empty() {
        return Err("GPU readback batch without rectangles".into());
    }
    let mut total = 0u64;
    let mut slots = Vec::with_capacity(rects.len());
    for rect in rects {
        if rect.empty() {
            return Err("GPU readback batch with an empty rectangle".into());
        }
        let stride = readback_stride(rect.w, bytes_per_pixel);
        slots.push(ReadbackSlot {
            offset: total,
            stride,
            width: rect.w,
            height: rect.h,
            bytes_per_pixel,
        });
        total = u64::from(stride)
            .checked_mul(u64::from(rect.h))
            .and_then(|bytes| total.checked_add(bytes))
            .ok_or_else(|| "GPU readback batch overflow".to_owned())?;
    }
    Ok((total, slots))
}

/// Pack the padded rows of one mapped staging range into tightly packed bytes.
/// A row that already meets the copy alignment (a 512-pixel RGBA tile) leaves
/// its rows contiguous, so one copy replaces one copy per row; a padded row
/// keeps the row loop.
pub(crate) fn unpad_readback_rows(
    mapped: &[u8],
    row_bytes: usize,
    stride: usize,
) -> Result<Vec<u8>, String> {
    if stride == 0 || row_bytes > stride || !mapped.len().is_multiple_of(stride) {
        return Err("GPU readback rows do not match their padded stride".into());
    }
    let mut out = Vec::with_capacity(row_bytes * (mapped.len() / stride));
    if row_bytes == stride {
        out.extend_from_slice(mapped);
        return Ok(out);
    }
    for line in mapped.chunks_exact(stride) {
        out.extend_from_slice(&line[..row_bytes]);
    }
    Ok(out)
}

pub(super) fn unpad_readback_slot(mapped: &[u8], slot: &ReadbackSlot) -> Result<Vec<u8>, String> {
    let row = slot.width as usize * slot.bytes_per_pixel as usize;
    let stride = slot.stride as usize;
    let start = usize::try_from(slot.offset)
        .map_err(|_| "GPU readback offset outside the host address space".to_owned())?;
    let len = usize::try_from(slot.bytes())
        .map_err(|_| "GPU readback length outside the host address space".to_owned())?;
    let end = start
        .checked_add(len)
        .ok_or_else(|| "GPU readback range overflow".to_owned())?;
    let span = mapped
        .get(start..end)
        .ok_or_else(|| "GPU readback range outside the mapping".to_owned())?;
    unpad_readback_rows(span, row, stride)
}

/// Split one mapped staging range into per-rectangle tightly packed bytes.
/// Rows are unpadded exactly as [`super::Frame::read_surface_rect`] unpads them.
#[cfg(test)]
pub(crate) fn split_mapped_rects(
    mapped: &[u8],
    slots: &[ReadbackSlot],
) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::with_capacity(slots.len());
    for slot in slots {
        out.push(unpad_readback_slot(mapped, slot)?);
    }
    Ok(out)
}

/// One staging buffer shared by a group of dirty-tile readbacks. The copy
/// commands live in the encoders of the frames that drew each tile, so a batch
/// outlives those frames but never the device. Dropping it returns the blob
/// bytes to the ledger (and recycles the unmapped buffer into the staging pool)
/// even when composition fails midway.
pub(crate) struct ReadbackBatch {
    pub(super) staging: PooledReadbackBuffer,
    pub(super) logical_bytes: u64,
    pub(super) slots: Vec<ReadbackSlot>,
}

/// A mapped batch. One rectangle is copied out per [`Self::slot`] call, so the
/// caller presents each tile while the staging range stays mapped and holds
/// no more than one tile of readback bytes at a time. Dropping the mapping
/// unmaps the buffer and marks it safe for pool recycling.
pub(crate) struct ReadbackMapping<'a> {
    pub(super) staging: &'a PooledReadbackBuffer,
    pub(super) view: Option<wgpu::BufferView>,
    pub(super) slots: &'a [ReadbackSlot],
}

impl ReadbackMapping<'_> {
    pub(crate) fn len(&self) -> usize {
        self.slots.len()
    }

    /// Tightly packed bytes of one rectangle, unpadded like the per-tile path.
    pub(crate) fn slot(&self, index: usize) -> Result<Vec<u8>, String> {
        let slot = self
            .slots
            .get(index)
            .ok_or_else(|| "GPU readback slot outside its batch".to_owned())?;
        unpad_readback_slot(
            self.view
                .as_ref()
                .ok_or_else(|| "GPU readback view dropped".to_owned())?,
            slot,
        )
    }
}

impl Drop for ReadbackMapping<'_> {
    fn drop(&mut self) {
        drop(self.view.take());
        self.staging.buffer().unmap();
        self.staging.mark_mapped(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn balanced_windows_staging_keeps_submissions_and_bounds_both_slots() {
        for stride in [256u32, 1024, 8192, 65536] {
            for height in [1u32, 2, 3, 513, 1025, 2049, 4097, 16384] {
                for max in [1, 3, 256, 1024, 8192] {
                    let rows = band_height(height, stride, u64::from(max) * u64::from(stride));
                    assert_eq!(height.div_ceil(rows), height.div_ceil(max));
                    assert!(rows <= max);
                    let second = second_band_bytes(height, rows, stride);
                    assert_eq!(second == 0, rows == height);
                    for offset in (rows..height).step_by(2 * rows as usize) {
                        assert!(
                            u64::from((height - offset).min(rows)) * u64::from(stride) <= second
                        );
                    }
                }
            }
        }
        assert_eq!(band_height(11, 256, 255), 0);
        assert_eq!(band_height(2049, 16384, 32 << 20), 1025);
    }

    #[test]
    fn select_pooled_slot_prefers_smallest_fit_within_2x() {
        assert_eq!(select_pooled_slot(&[], 4096), None);
        assert_eq!(select_pooled_slot(&[4096], 0), None);
        // Too small -> rejected.
        assert_eq!(select_pooled_slot(&[2048], 4096), None);
        // More than 2x larger -> rejected so tiny reads do not pin giant buffers.
        assert_eq!(select_pooled_slot(&[16384], 4096), None);
        // Exact 2x boundary -> accepted.
        assert_eq!(select_pooled_slot(&[8192], 4096), Some(0));
        // Picks smallest qualifying buffer among candidates.
        assert_eq!(select_pooled_slot(&[8192, 5120], 4096), Some(1));
        assert_eq!(select_pooled_slot(&[4096, 6144], 4096), Some(0));
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "physical Windows DX12 and Vulkan adapters required"]
    async fn windows_readback_balances_large_frames_and_replaces_stale_slots() {
        use crate::device::{Frame, NativeGpu};
        use futureox_design_kernel::math::Rect;
        let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
        for api in [wgpu::Backends::DX12, wgpu::Backends::VULKAN] {
            let mut gpu = NativeGpu::new(api).await.unwrap();
            assert_eq!(
                gpu.description.device_type.to_lowercase(),
                format!("{preference}gpu")
            );
            for pipelined in [false, true] {
                gpu.pipelined_readback = pipelined;
                let pool = &gpu.readback_pool;
                pool.lock().unwrap().clear();
                // One row over 32 MiB, with padding on every row.
                let rect = Rect::new(0, 0, 4095, 2049);
                let data: Vec<u8> = (0..rect.w * rect.h * 4).map(|i| (i % 251) as u8).collect();
                let mut frame = Frame::new(&gpu, &[], None, false, false);
                let image = frame.upload(rect, &data).unwrap();
                let start = std::time::Instant::now();
                assert!(frame.read_surface_rect(image, rect).unwrap() == data);
                let pool_bytes = pool.lock().unwrap().total_bytes;
                println!(
                    "{api:?} {preference} pipelined={pipelined} read_check_ms={} retained={pool_bytes}",
                    start.elapsed().as_millis()
                );
                assert!(pool_bytes <= 1025 * 16384);
                for edge in [80, 180, 420, 420] {
                    let crop = Rect::new(0, 0, edge, edge);
                    let bytes = frame.read_surface_rect(image, crop).unwrap();
                    for (index, row) in bytes.chunks_exact(edge as usize * 4).enumerate() {
                        let first = index * rect.w as usize * 4;
                        assert_eq!(row, &data[first..first + row.len()]);
                    }
                }
                let mut held = pool.lock().unwrap();
                let wanted = u64::from(readback_stride(420, 4)) * 420;
                assert_eq!(
                    held.buffers
                        .iter()
                        .filter(|(size, _)| *size == wanted)
                        .count(),
                    1
                );
                held.set_limit(0);
                assert_eq!(held.total_bytes, 0);
                held.set_limit(32 << 20);
            }
        }
    }

    #[test]
    fn can_pool_buffer_enforces_count_and_byte_caps() {
        let cap = 32 * 1024 * 1024;
        assert!(!can_pool_buffer(0, 0, 0, cap));
        assert!(can_pool_buffer(0, 0, 6 * 1024 * 1024, cap));
        assert!(can_pool_buffer(1, 6 * 1024 * 1024, 6 * 1024 * 1024, cap));
        // Exceeds MAX_POOLED_READBACK_BUFFERS (2).
        assert!(!can_pool_buffer(2, 12 * 1024 * 1024, 4096, cap));
        // Exceeds total byte cap.
        assert!(!can_pool_buffer(1, 20 * 1024 * 1024, 20 * 1024 * 1024, cap));
        // Single max-sized buffer still fits when empty.
        assert!(can_pool_buffer(0, 0, cap, cap));
    }

    #[test]
    fn readback_pool_clear_resets_accounting() {
        let mut pool = ReadbackStagingPool::new(32 * 1024 * 1024);
        assert_eq!(pool.total_bytes, 0);
        pool.clear();
        assert_eq!(pool.total_bytes, 0);
        assert!(pool.acquire(4096).is_none());
    }

    #[test]
    fn readback_ledger_blob_accounting_and_pressure_gate() {
        let ledger = GpuMemoryLedger::default();
        let bytes = 4 * 1024 * 1024;
        ledger.alloc(GpuMemoryCategory::Blob, bytes);
        assert_eq!(ledger.usage().blob_bytes, bytes);
        assert_eq!(ledger.usage().peak_blob_bytes, bytes);
        assert!(!ledger.needs_free());
        ledger.free(GpuMemoryCategory::Blob, bytes);
        assert_eq!(ledger.usage().blob_bytes, 0);
        assert_eq!(ledger.usage().peak_blob_bytes, bytes);

        // Under memory pressure, recycling must be suppressed (`needs_free()`).
        let limit = ledger.limit_bytes();
        ledger.alloc(GpuMemoryCategory::Texture, limit);
        assert!(ledger.needs_free());
        ledger.free(GpuMemoryCategory::Texture, limit);
        assert!(!ledger.needs_free());
    }
}
