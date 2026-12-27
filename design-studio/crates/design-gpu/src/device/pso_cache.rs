//! Bounded, content-free binary `wgpu::PipelineCache` disk persistence.
//!
//! Keeps `design-gpu` strictly `#![forbid(unsafe_code)]`: the trusted host
//! (e.g. `design-desktop-napi`) supplies a validated [`PipelineCacheFactory`]
//! that wraps `unsafe { device.create_pipeline_cache(...) }` behind an explicit
//! `Features::PIPELINE_CACHE` check and `fallback: true`, while this module
//! manages SHA-256 keying, bounded disk reads, and atomic writes via
//! [`PipelineBinaryDiskCache`].

use crate::zero_copy_surface::PipelineBinaryDiskCache;
#[cfg(windows)]
use futureox_design_native_accel::windows_pipeline::Fragment;
use std::path::Path;

/// Host-supplied audited constructor for `wgpu::PipelineCache`.
pub type PipelineCacheFactory =
    fn(&wgpu::Device, &wgpu::AdapterInfo, Option<&[u8]>) -> Option<wgpu::PipelineCache>;

#[cfg(windows)]
pub(super) struct Dx12Artifacts {
    compiler: futureox_design_native_accel::windows_pipeline::Dx12Fragments,
    disk: PipelineBinaryDiskCache,
    pub(super) area: String,
}

#[cfg(windows)]
impl Dx12Artifacts {
    pub(super) fn open(
        factory: Option<Factory>,
        info: &wgpu::AdapterInfo,
        compiler: Option<&str>,
        features: wgpu::Features,
    ) -> Option<Self> {
        if !matches!(factory, Some(Factory::Sidecar))
            || !features.contains(wgpu::Features::PASSTHROUGH_SHADERS)
        {
            return None;
        }
        let dir = std::env::var_os("FUTUREOX_PIPELINE_CACHE_DIR")?;
        if !Path::new(&dir).is_absolute() {
            return None;
        }
        let compiler =
            futureox_design_native_accel::windows_pipeline::Dx12Fragments::new(info, compiler)?;
        Some(Self {
            compiler,
            disk: PipelineBinaryDiskCache::new(dir),
            area: String::new(),
        })
    }

    pub(super) fn fragment(
        &self,
        device: &wgpu::Device,
        source: &str,
        mode: usize,
    ) -> Option<wgpu::ShaderModule> {
        self.get(device, source, Fragment::Paint(mode.try_into().ok()?))
            .0
    }

    fn get(
        &self,
        device: &wgpu::Device,
        source: &str,
        stage: Fragment,
    ) -> (Option<wgpu::ShaderModule>, bool) {
        // Disk presence is a scheduling hint only. The compiler still validates
        // every blob and can rebuild it. Never probe or read the cache twice.
        let mut disk_entry = false;
        let module = self.compiler.fragment(
            device,
            source,
            stage,
            |key| {
                let bytes = self.disk.load(key).ok().flatten();
                disk_entry = bytes.is_some();
                bytes
            },
            |key, data| {
                let _ = self.disk.store(key, data);
            },
        );
        (module, disk_entry)
    }
}

impl super::NativeGpu {
    pub(super) fn area_fragment(&self) -> Option<wgpu::ShaderModule> {
        #[cfg(windows)]
        if let Some(cache) = &self.dx12_artifacts {
            return cache.get(&self.device, &cache.area, Fragment::Area).0;
        }
        None
    }

    pub(super) fn filter_fragment(&self) -> (Option<wgpu::ShaderModule>, bool) {
        #[cfg(windows)]
        if let (Some(cache), super::filter_programs::Filter::Source(source)) =
            (&self.dx12_artifacts, &self.float_filter_module)
        {
            return cache.get(&self.device, source, Fragment::Filter);
        }
        (None, false)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Factory {
    Host(PipelineCacheFactory),
    #[cfg(windows)]
    Sidecar,
}

pub(crate) struct NativePipelineCache {
    cache: wgpu::PipelineCache,
    disk: PipelineBinaryDiskCache,
    key: String,
    #[cfg(windows)]
    sidecar: bool,
    #[cfg(windows)]
    original: Option<[u8; 32]>,
}

impl NativePipelineCache {
    pub(crate) fn open(
        dir: &Path,
        info: &wgpu::AdapterInfo,
        shader_compiler: Option<&str>,
        shader_sources: &[&str],
        device: &wgpu::Device,
        factory: Factory,
    ) -> Option<Self> {
        if !device.features().contains(wgpu::Features::PIPELINE_CACHE) {
            return None;
        }
        let disk = PipelineBinaryDiskCache::new(dir);
        let key = compute_pso_key(info, shader_compiler, shader_sources);
        #[cfg(windows)]
        if matches!(factory, Factory::Sidecar) {
            if info.backend != wgpu::Backend::Vulkan {
                return None;
            }
            let key = PipelineBinaryDiskCache::compute_key("win-vk-v1", "wgpu30", key.as_bytes());
            let initial = disk.load(&key).ok().flatten();
            let (cache, original) = futureox_design_native_accel::windows_pipeline::vulkan_cache(
                device,
                &key,
                initial.as_deref(),
            )?;
            return Some(Self {
                cache,
                disk,
                key,
                sidecar: true,
                original,
            });
        }
        let initial = disk.load(&key).ok().flatten();
        let cache = match factory {
            Factory::Host(create) => create(device, info, initial.as_deref())?,
            #[cfg(windows)]
            Factory::Sidecar => return None,
        };
        Some(Self {
            cache,
            disk,
            key,
            #[cfg(windows)]
            sidecar: false,
            #[cfg(windows)]
            original: None,
        })
    }

    pub(crate) fn handle(&self) -> &wgpu::PipelineCache {
        &self.cache
    }

    pub(crate) fn flush(&self) {
        #[cfg(windows)]
        if self.sidecar {
            if let Some(blob) = futureox_design_native_accel::windows_pipeline::changed_vulkan_cache(
                &self.cache,
                &self.key,
                self.original,
            ) {
                let _ = self.disk.store(&self.key, &blob);
            }
            return;
        }
        if let Some(blob) = self.cache.get_data()
            && !blob.is_empty()
        {
            let _ = self.disk.store(&self.key, &blob);
        }
    }
}

impl Drop for NativePipelineCache {
    fn drop(&mut self) {
        self.flush();
    }
}

pub(crate) fn compute_pso_key(
    info: &wgpu::AdapterInfo,
    shader_compiler: Option<&str>,
    shader_sources: &[&str],
) -> String {
    let adapter_tag = format!(
        "{:04x}:{:04x}:{}:{}:{}",
        info.vendor,
        info.device,
        info.driver,
        info.driver_info,
        shader_compiler.unwrap_or("default")
    );
    let backend_tag = format!("{:?}", info.backend);
    let mut descriptor = Vec::new();
    for src in shader_sources {
        descriptor.extend_from_slice(&(src.len() as u64).to_le_bytes());
        descriptor.extend_from_slice(src.as_bytes());
    }
    PipelineBinaryDiskCache::compute_key(&adapter_tag, &backend_tag, &descriptor)
}

#[cfg(test)]
mod tests {
    use super::compute_pso_key;

    fn sample_info(driver: &str) -> wgpu::AdapterInfo {
        wgpu::AdapterInfo {
            name: "Adapter".into(),
            vendor: 0x106b,
            device: 0x0001,
            device_type: wgpu::DeviceType::IntegratedGpu,
            device_pci_bus_id: String::new(),
            driver: driver.into(),
            driver_info: "1.0".into(),
            backend: wgpu::Backend::Metal,
            subgroup_min_size: 4,
            subgroup_max_size: 64,
            transient_saves_memory: Some(false),
            limit_bucket: None,
        }
    }

    #[test]
    fn pso_key_is_deterministic_content_free_hex_and_sensitive_to_driver_and_shaders() {
        let a = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_b"]);
        let b = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_b"]);
        let c = compute_pso_key(&sample_info("m2"), None, &["shader_a", "shader_b"]);
        let d = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_c"]);
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(a, c);
        assert_ne!(a, d);
    }
}
