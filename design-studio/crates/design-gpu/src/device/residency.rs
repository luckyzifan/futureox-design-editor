//! Bound optional cross-frame residency. Never lower the host admission
//! ceiling for a live surface or change formats, sample counts or readback.
use super::*;
#[cfg(windows)]
mod q12;
#[cfg(windows)]
use futureox_design_native_accel::windows_adapter::{BudgetMonitor, Headroom};

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Default)]
struct Pressure {
    // Keep 1/4 of each original pool cap below 256 MiB free. Give it all
    // back below 64 MiB. Three healthy polls suppress eviction oscillation.
    level: u8,
    healthy: u8,
}

#[cfg(any(windows, test))]
impl Pressure {
    fn observe(&mut self, available: Option<u64>) {
        let Some(bytes) = available else {
            self.healthy = 0;
            return;
        };
        let target = if bytes < 64 * MIB {
            2
        } else if bytes < 256 * MIB {
            1
        } else {
            0
        };
        if target >= self.level {
            self.level = target;
            self.healthy = 0;
        } else if bytes >= (if self.level == 2 { 96 } else { 320 }) * MIB {
            self.healthy += 1;
            if self.healthy == 3 {
                self.level = target;
                self.healthy = 0;
            }
        } else {
            self.healthy = 0;
        }
    }

    fn limit(self, cap: u64) -> u64 {
        match self.level {
            0 => cap,
            1 => cap / 4,
            _ => 0,
        }
    }
}

#[cfg(windows)]
#[derive(Clone, Copy, Default)]
struct State {
    last: Option<Instant>,
    local: Pressure,
    staging: Pressure,
}

#[cfg(windows)]
pub(super) struct Residency {
    preview_pipeline: std::cell::OnceCell<wgpu::ComputePipeline>,
    pub(super) nvidia_discrete: bool,
    monitor: BudgetMonitor,
    state: std::cell::Cell<State>,
    #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
    cuda: std::cell::RefCell<futureox_design_native_accel::preview_q12::WindowsWorkspace>,
}

#[cfg(windows)]
impl Residency {
    pub(super) fn new(adapter: &wgpu::Adapter) -> Self {
        let info = adapter.get_info();
        Self {
            nvidia_discrete: matches!(info.backend, wgpu::Backend::Vulkan | wgpu::Backend::Dx12)
                && info.vendor == 0x10de
                && info.device_type == wgpu::DeviceType::DiscreteGpu,
            monitor: BudgetMonitor::new(adapter),
            preview_pipeline: Default::default(),
            state: Default::default(),
            #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
            cuda: Default::default(),
        }
    }

    #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
    pub(super) fn release_preview(&self, ledger: &GpuMemoryLedger) {
        let mut workspace = self.cuda.borrow_mut();
        let held = workspace.resident_bytes();
        workspace.clear();
        ledger.free(GpuMemoryCategory::Buffer, held);
    }

    #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
    pub(super) fn preview(
        &self,
        bytes: Vec<u8>,
        ledger: &GpuMemoryLedger,
    ) -> Result<Vec<u8>, &'static str> {
        let mut workspace = self.cuda.borrow_mut();
        let growth = workspace.growth(bytes.len());
        if growth > 0 && ledger.would_exceed(growth) {
            ledger.note_rejection(growth);
            return Err("CUDA preview exceeds GPU working budget");
        }
        let before = workspace.resident_bytes();
        let converted = workspace.resolve_owned(bytes);
        let held = workspace.resident_bytes();
        if held > before {
            ledger.alloc(GpuMemoryCategory::Buffer, held - before);
        } else if held < before {
            ledger.free(GpuMemoryCategory::Buffer, before - held);
        }
        if held > 0 && (ledger.needs_free() || self.state.get().local.level > 0) {
            workspace.clear();
            ledger.free(GpuMemoryCategory::Buffer, held);
        }
        converted
    }

    fn refresh(&self, device: &wgpu::Device) {
        let now = Instant::now();
        if self
            .state
            .get()
            .last
            .is_some_and(|last| now.duration_since(last) < Duration::from_millis(250))
        {
            return;
        }
        self.update(now, self.monitor.sample(device));
    }

    fn update(&self, now: Instant, snapshot: Headroom) {
        let mut state = self.state.get();
        state.local.observe(snapshot.local);
        state.staging.observe(snapshot.staging);
        state.last = Some(now);
        self.state.set(state);
    }
}

impl NativeGpu {
    pub(super) fn texture_pool_limit(&self) -> u64 {
        #[cfg(windows)]
        {
            self.residency
                .state
                .get()
                .local
                .limit(POOLED_FRAME_TEXTURE_BYTES)
        }
        #[cfg(not(windows))]
        {
            POOLED_FRAME_TEXTURE_BYTES
        }
    }

    pub(super) fn staging_band_limit(&self, _stride: u32) -> u64 {
        #[cfg(windows)]
        {
            // Always make progress on a legal row, even with no spare pool.
            self.residency
                .state
                .get()
                .staging
                .limit(MAX_READBACK_STAGING_BYTES)
                .max(2 * MIB)
                .max(u64::from(_stride))
                .min(MAX_READBACK_STAGING_BYTES)
        }
        #[cfg(not(windows))]
        {
            MAX_READBACK_STAGING_BYTES
        }
    }

    pub(super) fn trim_between_frames(&self) {
        let generation = self.image_generation.get();
        #[cfg(windows)]
        let (generation, cap) = {
            self.residency.refresh(&self.device);
            let state = self.residency.state.get();
            #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
            if state.local.level > 0 || self.ledger.needs_free() {
                self.residency.release_preview(&self.ledger);
            }
            self.texture_pool
                .borrow_mut()
                .trim(self.texture_pool_limit());
            if let Ok(mut pool) = self.readback_pool.lock() {
                pool.set_limit(state.staging.limit(MAX_READBACK_STAGING_BYTES));
            }
            // Under explicit driver pressure even the most recently used
            // entries are reclaimable here, before binding a single image.
            (
                generation.saturating_add(u64::from(state.local.level > 0)),
                state.local.limit(PERSISTENT_IMAGE_BYTES),
            )
        };
        #[cfg(not(windows))]
        let cap = PERSISTENT_IMAGE_BYTES;
        if self.ledger.needs_free() {
            self.texture_pool.borrow_mut().clear();
            if let Ok(mut pool) = self.readback_pool.lock() {
                pool.clear();
            }
        }
        evict_resident_images(
            &mut self.image_textures.borrow_mut(),
            &self.image_texture_bytes,
            &self.ledger,
            generation,
            cap,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(windows, feature = "cuda-preview", target_arch = "x86_64"))]
    #[tokio::test]
    #[ignore = "NVIDIA GPU, CUDA preview explicitly requested"]
    async fn windows_cuda_residency_honors_the_host_ledger() {
        assert_eq!(std::env::var("FUTUREOX_CUDA_PREVIEW").as_deref(), Ok("1"));
        let mut gpu = NativeGpu::new(wgpu::Backends::VULKAN).await.unwrap();
        let ledger = GpuMemoryLedger::new(3 * MIB);
        gpu.set_memory_ledger(ledger.clone());
        let pixels = vec![0u8; 2 * MIB as usize];
        for len in [2 * MIB, MIB] {
            let data = pixels[..len as usize].to_vec();
            let output = gpu.residency.preview(data.clone(), &ledger).unwrap();
            assert!(output == data);
            assert_eq!(ledger.usage().total_bytes(), 2 * MIB);
        }
        assert!(
            gpu.residency
                .preview(vec![0; 4 * MIB as usize], &ledger)
                .is_err()
        );
        assert_eq!(ledger.usage().total_bytes(), 2 * MIB);
        gpu.residency.update(
            Instant::now(),
            Headroom {
                local: Some(0),
                staging: None,
            },
        );
        gpu.trim_between_frames();
        assert_eq!(ledger.usage().total_bytes(), 0);
    }

    #[test]
    fn pressure_reclaims_immediately_and_recovers_only_on_consecutive_samples() {
        let mut p = Pressure::default();
        let cap = 64 * MIB;
        assert_eq!(p.limit(cap), cap);
        p.observe(Some(100 * MIB));
        assert_eq!(p.limit(cap), cap / 4);
        p.observe(Some(0));
        for sample in [
            Some(u64::MAX),
            Some(u64::MAX),
            None,
            Some(90 * MIB),
            Some(100 * MIB),
            Some(100 * MIB),
        ] {
            p.observe(sample);
            assert_eq!(p.limit(cap), 0);
        }
        p.observe(Some(100 * MIB));
        assert_eq!(p.limit(cap), cap / 4);
        for _ in 0..4 {
            p.observe(Some(290 * MIB));
        }
        assert_eq!(p.limit(cap), cap / 4);
        for _ in 0..3 {
            p.observe(Some(512 * MIB));
        }
        assert_eq!(p.limit(cap), cap);
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires physical Windows hardware with both APIs"]
    async fn live_headroom_and_banded_readback_under_pressure() {
        let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
        for api in [wgpu::Backends::DX12, wgpu::Backends::VULKAN] {
            let gpu = NativeGpu::new(api).await.unwrap();
            assert_eq!(
                gpu.description.device_type.to_lowercase(),
                format!("{preference}gpu")
            );
            let sample = gpu.residency.monitor.sample(&gpu.device);
            assert!(sample.local.is_some() && sample.staging.is_some());
            println!(
                "{api:?} {preference} sample_mib={:?}",
                [sample.local.unwrap() / MIB, sample.staging.unwrap() / MIB]
            );
            let rect = futureox_design_kernel::math::Rect::new(0, 0, 1023, 1050);
            let data: Vec<u8> = (0..rect.w * rect.h * 4).map(|i| (i % 251) as u8).collect();
            let host = gpu.surface_budget_bytes;
            for bytes in [u64::MAX, 100 * MIB, 0] {
                gpu.residency.update(
                    Instant::now(),
                    Headroom {
                        local: Some(bytes),
                        staging: Some(bytes),
                    },
                );
                let mut frame = Frame::new(&gpu, &[], None, false, false);
                let surface = frame.upload(rect, &data).unwrap();
                assert_eq!(frame.read_surface_rect(surface, rect).unwrap(), data);
                assert_eq!(gpu.surface_budget_bytes, host);
                if bytes == 0 {
                    assert_eq!(gpu.texture_pool_limit(), 0);
                    assert_eq!(gpu.staging_band_limit(4096), 2 * MIB);
                }
            }
        }
    }
}
