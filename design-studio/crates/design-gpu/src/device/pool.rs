//! Segregated size-class texture pool (`O(1)` acquire/release) and single-pass
//! LRU eviction for device-resident decoded images.
use futureox_design_kernel::memory::{GpuMemoryCategory, GpuMemoryLedger};
use rustc_hash::FxHashMap;
use std::collections::HashMap;
use std::sync::Arc;

pub(super) struct PooledTexture {
    pub(super) texture: wgpu::Texture,
    pub(super) view: wgpu::TextureView,
}

/// Cross-frame bounded render-target pool bucketed by `(width, height, floating)`.
/// Replaces linear `Vec` scans with `O(1)` LIFO bucket pops so hot render-target
/// reuse hits warm memory immediately.
#[derive(Default)]
pub(super) struct TexturePool {
    by_spec: FxHashMap<(u32, u32, bool), Vec<PooledTexture>>,
    count: usize,
    bytes: u64,
}

impl TexturePool {
    #[inline]
    pub(super) fn acquire(
        &mut self,
        width: u32,
        height: u32,
        floating: bool,
        required_bytes: u64,
    ) -> Option<(wgpu::Texture, wgpu::TextureView)> {
        let bucket = self.by_spec.get_mut(&(width, height, floating))?;
        let hit = bucket.pop()?;
        self.count -= 1;
        self.bytes = self.bytes.saturating_sub(required_bytes);
        Some((hit.texture, hit.view))
    }

    #[inline]
    pub(super) fn release(
        &mut self,
        width: u32,
        height: u32,
        floating: bool,
        texture: wgpu::Texture,
        view: wgpu::TextureView,
        max_bytes: u64,
        max_count: usize,
    ) {
        let bytes = width as u64 * height as u64 * if floating { 16 } else { 4 };
        if self.bytes.saturating_add(bytes) <= max_bytes && self.count < max_count {
            self.bytes += bytes;
            self.count += 1;
            self.by_spec
                .entry((width, height, floating))
                .or_default()
                .push(PooledTexture { texture, view });
        }
    }

    pub(super) fn clear(&mut self) {
        self.by_spec.clear();
        self.count = 0;
        self.bytes = 0;
    }
}

pub(super) struct ResidentImage {
    pub(super) key: Arc<str>,
    pub(super) texture: wgpu::Texture,
    pub(super) view: wgpu::TextureView,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) floating: bool,
    pub(super) last_used: u64,
}

/// Evict least-recently-used device-resident images in one `O(N log N)` pass
/// instead of repeated `O(N)` `min_by_key` scans whenever the persistent image
/// budget or host memory pressure triggers eviction.
pub(super) fn evict_resident_images(
    persistent: &mut HashMap<Arc<str>, ResidentImage>,
    image_texture_bytes: &std::cell::Cell<u64>,
    ledger: &GpuMemoryLedger,
    generation: u64,
    max_bytes: u64,
) {
    let pressure = ledger.needs_free();
    if image_texture_bytes.get() <= max_bytes && !pressure {
        return;
    }
    let mut candidates: Vec<(u64, Arc<str>)> = persistent
        .iter()
        .filter(|(_, e)| e.last_used < generation)
        .map(|(k, e)| (e.last_used, Arc::clone(k)))
        .collect();
    if candidates.is_empty() {
        return;
    }
    candidates.sort_unstable_by_key(|&(used, _)| used);
    let mut freed_under_pressure = false;
    for (_, victim) in candidates {
        if image_texture_bytes.get() <= max_bytes && !ledger.needs_free() {
            break;
        }
        if let Some(entry) = persistent.remove(&victim) {
            let bytes =
                entry.width as u64 * entry.height as u64 * if entry.floating { 16 } else { 4 };
            image_texture_bytes.set(image_texture_bytes.get() - bytes);
            ledger.free(GpuMemoryCategory::Texture, bytes);
            freed_under_pressure |= pressure;
            drop(entry.texture);
        }
    }
    if freed_under_pressure {
        ledger.note_free_event();
    }
}
